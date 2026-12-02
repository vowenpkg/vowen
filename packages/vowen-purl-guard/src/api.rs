use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::{Notify, OnceCell, oneshot};

use crate::malware_filter::{FilterResult, MalwareFilter, default_cache_dir, write_file_atomic};

pub const API_URL: &str = "https://purl-api.socket.dev/batch";
const CLEAN_CACHE_TTL_SECS: u64 = 15 * 60;
const ACTIONABLE_CACHE_TTL_SECS: u64 = 5 * 60;
const FILTER_RETRY_BACKOFF: Duration = Duration::from_secs(60);
const CACHE_LIMIT: usize = 2_000;
const MAX_RESPONSE_BYTES: usize = 2_000_000;
const BATCH_WINDOW: Duration = Duration::from_millis(15);
const BATCH_MAX_SIZE: usize = 100;

type BatchEntry = (String, oneshot::Sender<Verdict>);

#[derive(Default)]
enum BatchState {
    #[default]
    Idle,
    Collecting {
        entries: Vec<BatchEntry>,
    },
}

impl BatchState {
    fn enqueue(&mut self, entry: BatchEntry) -> (bool, bool) {
        match self {
            Self::Idle => {
                let entries = vec![entry];
                let batch_full = entries.len() >= BATCH_MAX_SIZE;
                *self = Self::Collecting { entries };
                (true, batch_full)
            }
            Self::Collecting { entries } => {
                entries.push(entry);
                let batch_full = entries.len() >= BATCH_MAX_SIZE;
                (false, batch_full)
            }
        }
    }

    fn drain_to_idle(&mut self) -> Vec<BatchEntry> {
        match std::mem::take(self) {
            Self::Idle => Vec::new(),
            Self::Collecting { entries } => entries,
        }
    }
}

#[derive(Default)]
enum FilterState {
    #[default]
    Unloaded,
    Ready(Arc<MalwareFilter>),
    BackingOff {
        retry_at: Instant,
    },
}

impl FilterState {
    fn current_if_fresh(&self) -> Option<Arc<MalwareFilter>> {
        match self {
            Self::Ready(filter) if !filter.is_expired() => Some(filter.clone()),
            Self::Unloaded | Self::Ready(_) | Self::BackingOff { .. } => None,
        }
    }

    fn is_backing_off(&self, now: Instant) -> bool {
        matches!(self, Self::BackingOff { retry_at } if *retry_at > now)
    }

    fn transition_ready(&mut self, filter: MalwareFilter) -> Arc<MalwareFilter> {
        let arc = Arc::new(filter);
        *self = Self::Ready(arc.clone());
        arc
    }

    fn transition_backoff(&mut self, retry_at: Instant) {
        *self = Self::BackingOff { retry_at };
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerdictKind {
    Allow,
    Warn,
    Block,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Verdict {
    pub blocked: bool,
    pub warning: bool,
    pub detail: String,
    pub cacheable: bool,
}

impl Verdict {
    pub fn allow(detail: impl Into<String>) -> Self {
        Self {
            blocked: false,
            warning: false,
            detail: detail.into(),
            cacheable: true,
        }
    }

    pub fn warn(detail: impl Into<String>) -> Self {
        Self {
            blocked: false,
            warning: true,
            detail: detail.into(),
            cacheable: true,
        }
    }

    pub fn block(detail: impl Into<String>, cacheable: bool) -> Self {
        Self {
            blocked: true,
            warning: false,
            detail: detail.into(),
            cacheable,
        }
    }

    pub fn kind(&self) -> VerdictKind {
        if self.blocked {
            VerdictKind::Block
        } else if self.warning {
            VerdictKind::Warn
        } else {
            VerdictKind::Allow
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedVerdict {
    expires_at_secs: u64,
    verdict: Verdict,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn load_verdict_cache(path: &Path) -> HashMap<String, CachedVerdict> {
    let Ok(bytes) = fs::read(path) else {
        return HashMap::new();
    };
    let Ok(mut entries) = serde_json::from_slice::<HashMap<String, CachedVerdict>>(&bytes) else {
        return HashMap::new();
    };
    let now = now_unix_secs();
    entries.retain(|_, item| item.expires_at_secs > now);
    entries
}

fn save_verdict_cache(path: &Path, entries: &HashMap<String, CachedVerdict>) {
    if let Ok(bytes) = serde_json::to_vec(entries) {
        let _ = write_file_atomic(path, &bytes);
    }
}

pub struct PurlClient {
    http: Client,
    token: Option<String>,
    api_url: String,
    filter_url: String,
    cache_dir: Option<PathBuf>,
    verdict_cache_path: Option<PathBuf>,
    cache: Mutex<HashMap<String, CachedVerdict>>,
    in_flight: tokio::sync::Mutex<HashMap<String, Arc<OnceCell<Verdict>>>>,
    pending: Mutex<BatchState>,
    batch_full: Notify,
    filter_state: tokio::sync::Mutex<FilterState>,
}

impl PurlClient {
    pub fn new() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::new_with_env(&|key| std::env::var_os(key))
    }

    fn new_with_env(
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let token = get_env("SOCKET_API_TOKEN")
            .and_then(|value| value.into_string().ok())
            .or_else(|| get_env("SOCKET_API_KEY").and_then(|value| value.into_string().ok()));
        Self::with_token_and_config(
            token,
            get_env,
            API_URL.to_owned(),
            crate::malware_filter::MALWARE_FILTER_URL.to_owned(),
            default_cache_dir(),
            &[],
        )
    }

    pub fn with_token(
        token: Option<String>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::with_token_and_config(
            token,
            &|key| std::env::var_os(key),
            API_URL.to_owned(),
            crate::malware_filter::MALWARE_FILTER_URL.to_owned(),
            default_cache_dir(),
            &[],
        )
    }

    fn with_token_and_config(
        token: Option<String>,
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
        api_url: String,
        filter_url: String,
        cache_dir: Option<PathBuf>,
        resolve_overrides: &[(&str, std::net::SocketAddr)],
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let mut builder = Client::builder()
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(10));
        for &(host, addr) in resolve_overrides {
            builder = builder.resolve(host, addr);
        }
        let mut certificates = Vec::new();
        let mut paths = std::collections::HashSet::new();
        for key in [
            "SSL_CERT_FILE",
            "NODE_EXTRA_CA_CERTS",
            "CURL_CA_BUNDLE",
            "REQUESTS_CA_BUNDLE",
            "PIP_CERT",
            "CARGO_HTTP_CAINFO",
            "GIT_SSL_CAINFO",
            "npm_config_cafile",
            "YARN_HTTPS_CA_FILE_PATH",
        ] {
            let Some(path) = get_env(key) else {
                continue;
            };
            let path = std::path::PathBuf::from(path);
            if !paths.insert(path.clone()) {
                continue;
            }
            let pem = std::fs::read(&path)?;
            let mut parsed = reqwest::Certificate::from_pem_bundle(&pem)?;
            if parsed.is_empty() {
                return Err(format!("{key} contains no trusted certificates").into());
            }
            certificates.append(&mut parsed);
        }
        if !certificates.is_empty() {
            builder = builder.tls_certs_merge(certificates);
        }
        let http = builder.build()?;
        let scope = token
            .as_deref()
            .map(|value| format!("{:x}", Sha256::digest(value.as_bytes()))[..12].to_owned())
            .unwrap_or_else(|| "anon".to_owned());
        let verdict_cache_path = cache_dir
            .as_ref()
            .map(|dir| dir.join(format!("verdicts-{scope}.json")));
        let initial_cache = verdict_cache_path
            .as_deref()
            .map(load_verdict_cache)
            .unwrap_or_default();
        Ok(Self {
            http,
            token,
            api_url,
            filter_url,
            cache_dir,
            verdict_cache_path,
            cache: Mutex::new(initial_cache),
            in_flight: tokio::sync::Mutex::new(HashMap::new()),
            pending: Mutex::new(BatchState::default()),
            batch_full: Notify::new(),
            filter_state: tokio::sync::Mutex::new(FilterState::default()),
        })
    }

    async fn check_local_malware_filter(&self, purl: &str) -> FilterResult {
        // Single-flight: holding the async mutex across load_or_fetch ensures at
        // most one task loads/fetches the filter while concurrent requests wait.
        let filter = {
            let mut state = self.filter_state.lock().await;
            if let Some(existing) = state.current_if_fresh() {
                existing
            } else if state.is_backing_off(Instant::now()) {
                return FilterResult::FilterUnavailable;
            } else {
                match MalwareFilter::load_or_fetch_from_url(
                    &self.http,
                    &self.filter_url,
                    self.cache_dir.as_deref(),
                )
                .await
                {
                    Ok(loaded) => state.transition_ready(loaded),
                    Err(_) => {
                        state.transition_backoff(Instant::now() + FILTER_RETRY_BACKOFF);
                        return FilterResult::FilterUnavailable;
                    }
                }
            }
        };
        filter.check_purl(purl)
    }

    pub async fn check(&self, purl: &str) -> Verdict {
        let now = now_unix_secs();
        if let Some(entry) = self.cache.lock().expect("cache poisoned").get(purl)
            && entry.expires_at_secs > now
        {
            return entry.verdict.clone();
        }
        if self.check_local_malware_filter(purl).await == FilterResult::NoFilterMatch {
            return Verdict::allow("no known malware (filter)");
        }
        let key = purl.to_owned();
        let cell = {
            let mut in_flight = self.in_flight.lock().await;
            in_flight
                .entry(key.clone())
                .or_insert_with(|| Arc::new(OnceCell::new()))
                .clone()
        };
        let verdict = cell
            .get_or_init(|| async { self.enqueue_batch(key.clone()).await })
            .await
            .clone();
        if verdict.cacheable {
            let ttl = match verdict.kind() {
                VerdictKind::Block | VerdictKind::Warn => ACTIONABLE_CACHE_TTL_SECS,
                VerdictKind::Allow => CLEAN_CACHE_TTL_SECS,
            };
            let snapshot = {
                let mut cache = self.cache.lock().expect("cache poisoned");
                let now = now_unix_secs();
                cache.retain(|_, item| item.expires_at_secs > now);
                if cache.len() >= CACHE_LIMIT
                    && !cache.contains_key(&key)
                    && let Some(oldest_key) = cache.keys().next().cloned()
                {
                    cache.remove(&oldest_key);
                }
                cache.insert(
                    key.clone(),
                    CachedVerdict {
                        expires_at_secs: now + ttl,
                        verdict: verdict.clone(),
                    },
                );
                self.verdict_cache_path.as_ref().map(|_| cache.clone())
            };
            if let (Some(path), Some(entries)) = (self.verdict_cache_path.as_deref(), snapshot) {
                save_verdict_cache(path, &entries);
            }
        }
        let mut in_flight = self.in_flight.lock().await;
        if in_flight
            .get(&key)
            .is_some_and(|entry| Arc::ptr_eq(entry, &cell))
        {
            in_flight.remove(&key);
        }
        verdict
    }

    async fn enqueue_batch(&self, purl: String) -> Verdict {
        let (tx, rx) = oneshot::channel();
        let should_flush = {
            let mut pending = self.pending.lock().expect("pending batch poisoned");
            let (should_spawn_flusher, batch_full) = pending.enqueue((purl, tx));
            if batch_full {
                self.batch_full.notify_one();
            }
            should_spawn_flusher
        };
        if should_flush {
            let _ = tokio::time::timeout(BATCH_WINDOW, self.batch_full.notified()).await;
            let entries = self
                .pending
                .lock()
                .expect("pending batch poisoned")
                .drain_to_idle();
            let mut unique_purls: Vec<String> = entries.iter().map(|(p, _)| p.clone()).collect();
            unique_purls.sort();
            unique_purls.dedup();
            match self.request_batch(&unique_purls).await {
                Ok(verdicts) => {
                    for (item_purl, sender) in entries {
                        let verdict = verdicts.get(&item_purl).cloned().unwrap_or_else(|| {
                            Verdict::block(
                                format!("PURL API error: no result for {item_purl}"),
                                false,
                            )
                        });
                        let _ = sender.send(verdict);
                    }
                }
                Err(error) => {
                    for (_, sender) in entries {
                        let _ = sender.send(Verdict::block(error.clone(), false));
                    }
                }
            }
        }
        rx.await
            .unwrap_or_else(|_| Verdict::block("PURL API error: batch waiter dropped", false))
    }

    async fn request_batch(&self, purls: &[String]) -> Result<HashMap<String, Verdict>, String> {
        let mut url =
            Url::parse(&self.api_url).map_err(|error| format!("PURL API error: {error}"))?;
        url.query_pairs_mut()
            .append_pair("alerts", "true")
            .append_pair("purlErrors", "true");
        let socket_api_origin =
            url.scheme() == "https" && url.host_str() == Some("purl-api.socket.dev");
        let components: Vec<Value> = purls
            .iter()
            .map(|purl| serde_json::json!({ "purl": purl }))
            .collect();
        let mut request = self
            .http
            .post(url)
            .header("accept", "application/x-ndjson, application/json")
            .header("user-agent", "vowen-purl-guard/0.1.0")
            .json(&serde_json::json!({ "components": components }));
        // Never attach the Socket credential to a configurable registry or
        // caller-selected endpoint. This request has one fixed Socket origin.
        if socket_api_origin && let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let response = request
            .send()
            .await
            .map_err(|error| format!("PURL API error: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("PURL API error: HTTP {}", response.status()));
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_RESPONSE_BYTES as u64)
        {
            return Err("PURL API error: response exceeded the 2 MB limit".into());
        }
        let body = response
            .bytes()
            .await
            .map_err(|error| format!("PURL API error: {error}"))?;
        if body.len() > MAX_RESPONSE_BYTES {
            return Err("PURL API error: response exceeded the 2 MB limit".into());
        }
        let text = std::str::from_utf8(&body)
            .map_err(|_| "PURL API error: invalid UTF-8 response".to_owned())?;
        parse_batch_response(text, purls)
    }
}

fn parse_batch_response(
    body: &str,
    requested: &[String],
) -> Result<HashMap<String, Verdict>, String> {
    let mut records = Vec::new();
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        records.push(value);
    } else {
        for (index, line) in body
            .lines()
            .enumerate()
            .filter(|(_, line)| !line.trim().is_empty())
        {
            records.push(
                serde_json::from_str::<Value>(line)
                    .map_err(|_| format!("PURL API error: record {index} was invalid JSON"))?,
            );
        }
    }
    let expected: HashSet<&str> = requested.iter().map(String::as_str).collect();
    let mut grouped: HashMap<String, Vec<Value>> = HashMap::new();
    for record in records {
        if record.get("_type").and_then(Value::as_str) == Some("summary") {
            continue;
        }
        let error = if record.get("_type").and_then(Value::as_str) == Some("purlError") {
            record.get("value")
        } else {
            None
        };
        let input = error
            .and_then(|value| value.get("inputPurl"))
            .or_else(|| record.get("inputPurl"))
            .and_then(Value::as_str);
        let Some(input_purl) = input else {
            return Err("PURL API error: response did not match the requested PURL".into());
        };
        if !expected.contains(input_purl) {
            return Err("PURL API error: response did not match the requested PURL".into());
        }
        grouped
            .entry(input_purl.to_owned())
            .or_default()
            .push(record);
    }
    let mut verdicts = HashMap::with_capacity(requested.len());
    for purl in requested {
        let Some(purl_records) = grouped.get(purl) else {
            return Err(format!("PURL API error: no result for {purl}"));
        };
        verdicts.insert(purl.clone(), evaluate_records(purl_records)?);
    }
    Ok(verdicts)
}

#[cfg(test)]
fn parse_response(body: &str, requested: &str) -> Result<Verdict, String> {
    let mut verdicts = parse_batch_response(body, &[requested.to_owned()])?;
    verdicts
        .remove(requested)
        .ok_or_else(|| format!("PURL API error: no result for {requested}"))
}

fn evaluate_records(records: &[Value]) -> Result<Verdict, String> {
    let mut warning = false;
    let mut blocked = false;
    let mut findings = Vec::new();
    for record in records {
        if record.get("_type").and_then(Value::as_str) == Some("purlError")
            && let Some(error) = record.get("value")
        {
            return Ok(Verdict::block(
                error
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("PURL lookup failed"),
                false,
            ));
        }
        if record.get("type").and_then(Value::as_str).is_none() {
            return Err("PURL API error: malformed artifact type".to_owned());
        }
        let alerts = record
            .get("alerts")
            .and_then(Value::as_array)
            .ok_or_else(|| "PURL API error: malformed artifact response".to_owned())?;
        for alert in alerts {
            let kind = alert
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            if kind == "pendingScan" || kind == "notFound" {
                return Ok(Verdict::block(
                    format!("incomplete PURL verdict ({kind})"),
                    false,
                ));
            }
            match alert.get("action").and_then(Value::as_str) {
                Some("error") => {
                    blocked = true;
                    findings.push(
                        alert
                            .get("props")
                            .and_then(|v| v.get("description"))
                            .and_then(Value::as_str)
                            .unwrap_or(kind)
                            .to_owned(),
                    );
                }
                Some("warn") => {
                    warning = true;
                    findings.push(
                        alert
                            .get("props")
                            .and_then(|v| v.get("description"))
                            .and_then(Value::as_str)
                            .unwrap_or(kind)
                            .to_owned(),
                    );
                }
                _ => {}
            }
        }
    }
    let detail = if findings.is_empty() {
        "no known malware".to_owned()
    } else {
        findings.join("; ")
    };
    if blocked {
        Ok(Verdict::block(detail, true))
    } else if warning {
        Ok(Verdict::warn(detail))
    } else {
        Ok(Verdict::allow(detail))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_test_dir(prefix: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("vowen-{prefix}-{}-{id}", std::process::id()))
    }

    async fn read_http_request(stream: &mut (impl AsyncReadExt + Unpin)) -> (String, Vec<u8>) {
        let mut buf = Vec::new();
        while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
            let mut chunk = [0u8; 2048];
            let n = stream.read(&mut chunk).await.unwrap();
            assert_ne!(n, 0);
            buf.extend_from_slice(&chunk[..n]);
        }
        let header_end = buf.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let headers = String::from_utf8_lossy(&buf[..header_end]).into_owned();
        let content_length = headers
            .lines()
            .find_map(|line| {
                let (k, v) = line.split_once(':')?;
                k.eq_ignore_ascii_case("content-length")
                    .then(|| v.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        while buf.len() < header_end + content_length {
            let mut chunk = [0u8; 2048];
            let n = stream.read(&mut chunk).await.unwrap();
            assert_ne!(n, 0);
            buf.extend_from_slice(&chunk[..n]);
        }
        let body = buf[header_end..].to_vec();
        (headers, body)
    }

    async fn spawn_http_mock<F>(count: usize, handler: F) -> (String, tokio::task::JoinHandle<()>)
    where
        F: Fn(usize, String, Vec<u8>) -> Vec<u8> + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            for idx in 0..count {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (headers, body) = read_http_request(&mut stream).await;
                let response = handler(idx, headers, body);
                stream.write_all(&response).await.unwrap();
                let _ = stream.shutdown().await;
            }
        });
        (format!("http://{addr}"), handle)
    }

    fn http_response(status: &str, body: &[u8]) -> Vec<u8> {
        let header = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let mut out = header.into_bytes();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn constructs_client_with_env_tokens_and_ca_certificates() {
        let _ = PurlClient::new();
        let _ = PurlClient::with_token(None);

        let dir = temp_test_dir("api-env");
        fs::create_dir_all(&dir).unwrap();

        let certified =
            rcgen::generate_simple_self_signed(vec!["purl-api.socket.dev".to_owned()]).unwrap();
        let cert_path = dir.join("ca.pem");
        fs::write(&cert_path, certified.cert.pem()).unwrap();

        let empty_pem = dir.join("empty.pem");
        fs::write(&empty_pem, "").unwrap();

        let from_env = |entries: &[(&str, std::ffi::OsString)]| {
            let map: HashMap<&str, std::ffi::OsString> = entries.iter().cloned().collect();
            PurlClient::new_with_env(&|key| map.get(key).cloned())
        };

        let client = from_env(&[
            ("SOCKET_API_TOKEN", "tok-123".into()),
            ("SOCKET_API_KEY", "key-456".into()),
            ("SSL_CERT_FILE", cert_path.clone().into_os_string()),
            ("NODE_EXTRA_CA_CERTS", cert_path.into_os_string()),
        ])
        .unwrap();
        assert_eq!(client.token.as_deref(), Some("tok-123"));

        let fallback = from_env(&[("SOCKET_API_KEY", "key-456".into())]).unwrap();
        assert_eq!(fallback.token.as_deref(), Some("key-456"));

        let err = from_env(&[("SSL_CERT_FILE", empty_pem.into_os_string())]);
        assert!(err.is_err());

        let missing = from_env(&[("SSL_CERT_FILE", dir.join("missing.pem").into_os_string())]);
        assert!(missing.is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_multi_purl_batch_ndjson_responses() {
        let a = "pkg:npm/lodash@4.17.21";
        let b = "pkg:cargo/serde@1.0.228";
        let c = "pkg:pypi/requests@2.32.0";
        let body = format!(
            "{{\"_type\":\"summary\"}}\n\
             {{\"_type\":\"artifact\",\"inputPurl\":\"{a}\",\"type\":\"npm\",\"alerts\":[]}}\n\n\
             {{\"_type\":\"artifact\",\"inputPurl\":\"{b}\",\"type\":\"cargo\",\"alerts\":[{{\"type\":\"malware\",\"action\":\"error\",\"props\":{{\"description\":\"bad crate\"}}}},{{\"type\":\"telemetry\",\"action\":\"warn\",\"props\":{{\"description\":\"phone home\"}}}},{{\"type\":\"info\",\"action\":\"ignore\"}}]}}\n\
             {{\"_type\":\"artifact\",\"inputPurl\":\"{c}\",\"type\":\"pypi\",\"alerts\":[{{\"type\":\"deprecated\",\"action\":\"warn\"}}]}}\n"
        );
        let verdicts =
            parse_batch_response(&body, &[a.to_owned(), b.to_owned(), c.to_owned()]).unwrap();
        assert!(!verdicts[a].blocked);
        assert!(!verdicts[a].warning);
        assert!(verdicts[b].blocked);
        assert!(!verdicts[b].warning);
        assert!(verdicts[b].detail.contains("bad crate"));
        assert!(!verdicts[c].blocked);
        assert!(verdicts[c].warning);
        assert_eq!(verdicts[c].detail, "deprecated");
    }

    #[test]
    fn persists_prunes_and_handles_corrupt_verdict_cache_entries() {
        let dir = temp_test_dir("verdict-cache");
        let path = dir.join("verdicts-anon.json");
        assert!(load_verdict_cache(&path).is_empty());

        write_file_atomic(&path, b"{not-json").unwrap();
        assert!(load_verdict_cache(&path).is_empty());

        let now = now_unix_secs();
        let mut entries = HashMap::new();
        entries.insert(
            "pkg:npm/fresh@1.0.0".to_owned(),
            CachedVerdict {
                expires_at_secs: now + 600,
                verdict: Verdict {
                    blocked: false,
                    warning: false,
                    detail: "no known malware".to_owned(),
                    cacheable: true,
                },
            },
        );
        entries.insert(
            "pkg:npm/stale@1.0.0".to_owned(),
            CachedVerdict {
                expires_at_secs: now.saturating_sub(10),
                verdict: Verdict {
                    blocked: false,
                    warning: false,
                    detail: "old".to_owned(),
                    cacheable: true,
                },
            },
        );
        save_verdict_cache(&path, &entries);
        let loaded = load_verdict_cache(&path);
        assert!(loaded.contains_key("pkg:npm/fresh@1.0.0"));
        assert!(!loaded.contains_key("pkg:npm/stale@1.0.0"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_clear_and_actionable_results_for_the_requested_purl() {
        let purl = "pkg:npm/lodash@4.17.21";
        let clear =
            format!(r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[]}}"#);
        let verdict = parse_response(&clear, purl).unwrap();
        assert!(!verdict.blocked);
        assert!(!verdict.warning);
        assert!(verdict.cacheable);

        let alert = format!(
            r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[{{"type":"malware","action":"error","props":{{"description":"bad package"}}}}]}}"#
        );
        let verdict = parse_response(&alert, purl).unwrap();
        assert!(verdict.blocked);
        assert!(verdict.detail.contains("bad package"));
        assert!(verdict.cacheable);

        let purl_err = format!(
            r#"{{"_type":"purlError","value":{{"inputPurl":"{purl}","error":"invalid purl"}}}}"#
        );
        let verdict = parse_response(&purl_err, purl).unwrap();
        assert!(verdict.blocked);
        assert!(!verdict.cacheable);
        assert_eq!(verdict.detail, "invalid purl");

        let purl_err_default =
            format!(r#"{{"_type":"purlError","value":{{"inputPurl":"{purl}"}}}}"#);
        let verdict_default = parse_response(&purl_err_default, purl).unwrap();
        assert!(verdict_default.blocked);
        assert_eq!(verdict_default.detail, "PURL lookup failed");
        assert!(format!("{verdict_default:?}").contains("PURL lookup failed"));
    }

    #[test]
    fn rejects_incomplete_mismatched_and_malformed_api_results() {
        let purl = "pkg:npm/lodash@4.17.21";
        let pending = format!(
            r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[{{"type":"pendingScan"}}]}}"#
        );
        assert!(!parse_response(&pending, purl).unwrap().cacheable);

        let not_found = format!(
            r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[{{"type":"notFound"}}]}}"#
        );
        let nf = parse_response(&not_found, purl).unwrap();
        assert!(!nf.cacheable);
        assert!(nf.detail.contains("notFound"));

        let mismatch =
            r#"{"_type":"artifact","inputPurl":"pkg:npm/other@1.0.0","type":"npm","alerts":[]}"#;
        assert!(parse_response(mismatch, purl).is_err());
        assert!(parse_response("{}", purl).is_err());
        assert!(parse_response("not json\n{also-bad", purl).is_err());
        assert!(
            parse_batch_response(
                &format!(r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[]}}"#),
                &[purl.to_owned(), "pkg:npm/missing@1.0.0".to_owned()],
            )
            .is_err()
        );
        assert!(
            parse_response(
                &format!(r#"{{"_type":"artifact","inputPurl":"{purl}","alerts":[]}}"#),
                purl
            )
            .is_err()
        );
        assert!(
            parse_response(
                &format!(r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm"}}"#),
                purl
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn check_short_circuits_on_local_malware_filter_and_retries_after_backoff() {
        let wasm = crate::malware_filter::build_minimal_test_wasm(1, now_unix_secs() + 3600, 2);
        let (base_url, server) =
            spawn_http_mock(1, move |_, _, _| http_response("200 OK", &wasm)).await;

        let dir = temp_test_dir("api-filter-hit");
        let client = PurlClient::with_token_and_config(
            None,
            &|_| None,
            "http://127.0.0.1:1/batch".to_owned(),
            format!("{base_url}/filter"),
            Some(dir.clone()),
            &[],
        )
        .unwrap();

        let verdict = client.check("pkg:npm/lodash@4.17.21").await;
        assert!(!verdict.blocked);
        assert_eq!(verdict.detail, "no known malware (filter)");

        // Second check reuses in-memory cached filter without hitting network
        let verdict2 = client.check("pkg:npm/react@19.0.0").await;
        assert_eq!(verdict2.detail, "no known malware (filter)");
        server.await.unwrap();
        let _ = fs::remove_dir_all(&dir);

        // Filter fetch error sets retry backoff, then falls back to batch API
        let (api_url, api_server) = spawn_http_mock(2, |idx, _, _| {
            let purl = if idx == 0 {
                "pkg:npm/a@1.0.0"
            } else {
                "pkg:npm/b@1.0.0"
            };
            let body =
                format!(r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[]}}"#);
            http_response("200 OK", body.as_bytes())
        })
        .await;

        let client_backoff = PurlClient::with_token_and_config(
            None,
            &|_| None,
            format!("{api_url}/batch"),
            "http://127.0.0.1:1/filter".to_owned(),
            None,
            &[],
        )
        .unwrap();
        let v1 = client_backoff.check("pkg:npm/a@1.0.0").await;
        assert_eq!(v1.detail, "no known malware");
        // Second call sees next_retry_at > Instant::now() and skips filter fetch
        let v2 = client_backoff.check("pkg:npm/b@1.0.0").await;
        assert_eq!(v2.detail, "no known malware");
        api_server.await.unwrap();
    }

    #[tokio::test]
    async fn check_batches_coalesces_caches_evicts_and_scopes_by_token() {
        let batch_calls = Arc::new(AtomicUsize::new(0));
        let batch_calls_srv = batch_calls.clone();
        let (base_url, server) = spawn_http_mock(2, move |idx, headers, body| {
            batch_calls_srv.fetch_add(1, Ordering::SeqCst);
            // Non-Socket origin must never receive Bearer token
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let components = parsed["components"].as_array().unwrap();
            if idx == 0 {
                // Micro-batched and deduped concurrent requests
                assert_eq!(components.len(), 2);
                let mut lines = String::new();
                for c in components {
                    let p = c["purl"].as_str().unwrap();
                    if p == "pkg:npm/evil@1.0.0" {
                        lines.push_str(&format!(
                            r#"{{"_type":"artifact","inputPurl":"{p}","type":"npm","alerts":[{{"type":"malware","action":"error","props":{{"description":"malware"}}}}]}}"#
                        ));
                    } else {
                        lines.push_str(&format!(
                            r#"{{"_type":"artifact","inputPurl":"{p}","type":"npm","alerts":[]}}"#
                        ));
                    }
                    lines.push('\n');
                }
                http_response("200 OK", lines.as_bytes())
            } else {
                let p = components[0]["purl"].as_str().unwrap();
                let resp = format!(
                    r#"{{"_type":"artifact","inputPurl":"{p}","type":"npm","alerts":[]}}"#
                );
                http_response("200 OK", resp.as_bytes())
            }
        })
        .await;

        let dir = temp_test_dir("api-batch");
        let client_a = Arc::new(
            PurlClient::with_token_and_config(
                Some("token-alpha".to_owned()),
                &|_| None,
                format!("{base_url}/batch"),
                "http://127.0.0.1:1/filter".to_owned(),
                Some(dir.clone()),
                &[],
            )
            .unwrap(),
        );
        let client_b = PurlClient::with_token_and_config(
            Some("token-beta".to_owned()),
            &|_| None,
            format!("{base_url}/batch"),
            "http://127.0.0.1:1/filter".to_owned(),
            Some(dir.clone()),
            &[],
        )
        .unwrap();
        assert_ne!(client_a.verdict_cache_path, client_b.verdict_cache_path);

        // Two concurrent waiters for same PURL + one different PURL => coalesced & micro-batched into 1 call
        let (v1, v2, v3) = tokio::join!(
            client_a.check("pkg:npm/good@1.0.0"),
            client_a.check("pkg:npm/good@1.0.0"),
            client_a.check("pkg:npm/evil@1.0.0"),
        );
        assert!(!v1.blocked);
        assert!(!v2.blocked);
        assert!(v3.blocked);
        assert_eq!(batch_calls.load(Ordering::SeqCst), 1);

        // Memory cache hit does not trigger another HTTP call
        let cached = client_a.check("pkg:npm/good@1.0.0").await;
        assert!(!cached.blocked);
        assert_eq!(batch_calls.load(Ordering::SeqCst), 1);

        // Reloading from disk with same token gets persisted cache hit
        let reloaded = PurlClient::with_token_and_config(
            Some("token-alpha".to_owned()),
            &|_| None,
            format!("{base_url}/batch"),
            "http://127.0.0.1:1/filter".to_owned(),
            Some(dir.clone()),
            &[],
        )
        .unwrap();
        let disk_hit = reloaded.check("pkg:npm/good@1.0.0").await;
        assert!(!disk_hit.blocked);
        assert_eq!(batch_calls.load(Ordering::SeqCst), 1);

        // Test cache eviction when CACHE_LIMIT is reached
        {
            let mut cache = client_a.cache.lock().unwrap();
            cache.clear();
            let future = now_unix_secs() + 600;
            for i in 0..CACHE_LIMIT {
                cache.insert(
                    format!("pkg:npm/fill-{i}@1.0.0"),
                    CachedVerdict {
                        expires_at_secs: future,
                        verdict: Verdict {
                            blocked: false,
                            warning: false,
                            detail: "ok".to_owned(),
                            cacheable: true,
                        },
                    },
                );
            }
        }
        let evicted = client_a.check("pkg:npm/overflow@1.0.0").await;
        assert!(!evicted.blocked);
        assert_eq!(client_a.cache.lock().unwrap().len(), CACHE_LIMIT);

        server.await.unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn check_flushes_at_batch_max_size_and_handles_http_and_body_errors() {
        // 1. BATCH_MAX_SIZE (100) flush
        let (base_url, server) = spawn_http_mock(1, |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let components = parsed["components"].as_array().unwrap();
            assert_eq!(components.len(), BATCH_MAX_SIZE);
            let mut lines = String::new();
            for c in components {
                let p = c["purl"].as_str().unwrap();
                lines.push_str(&format!(
                    r#"{{"_type":"artifact","inputPurl":"{p}","type":"npm","alerts":[]}}"#
                ));
                lines.push('\n');
            }
            http_response("200 OK", lines.as_bytes())
        })
        .await;
        let client = Arc::new(
            PurlClient::with_token_and_config(
                None,
                &|_| None,
                format!("{base_url}/batch"),
                "http://127.0.0.1:1/filter".to_owned(),
                None,
                &[],
            )
            .unwrap(),
        );
        let mut handles = Vec::with_capacity(BATCH_MAX_SIZE);
        for i in 0..BATCH_MAX_SIZE {
            let c = client.clone();
            handles.push(tokio::spawn(async move {
                c.check(&format!("pkg:npm/bulk-{i:03}@1.0.0")).await
            }));
        }
        for h in handles {
            let v = h.await.unwrap();
            assert!(!v.blocked);
        }
        server.await.unwrap();

        // 2. HTTP 500, oversized Content-Length, oversized chunked body, invalid UTF-8, truncated stream
        let (err_url, err_server) = spawn_http_mock(5, |idx, _, _| match idx {
            0 => http_response("500 Internal Server Error", b"boom"),
            1 => {
                // Advertise > 2MB Content-Length and close immediately
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    MAX_RESPONSE_BYTES + 1
                )
                .into_bytes()
            }
            2 => {
                // Chunked body > 2MB without Content-Length
                let payload = vec![b'x'; MAX_RESPONSE_BYTES + 1];
                let mut out = format!(
                    "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
                    payload.len()
                )
                .into_bytes();
                out.extend_from_slice(&payload);
                out.extend_from_slice(b"\r\n0\r\n\r\n");
                out
            }
            3 => http_response("200 OK", &[0xff, 0xfe, 0xfd]),
            _ => b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\npart".to_vec(),
        })
        .await;

        let err_client = PurlClient::with_token_and_config(
            None,
            &|_| None,
            format!("{err_url}/batch"),
            "http://127.0.0.1:1/filter".to_owned(),
            None,
            &[],
        )
        .unwrap();

        let v500 = err_client.check("pkg:npm/e1@1.0.0").await;
        assert!(v500.blocked);
        assert!(v500.detail.contains("HTTP 500"));

        let v_cl = err_client.check("pkg:npm/e2@1.0.0").await;
        assert!(v_cl.blocked);
        assert!(v_cl.detail.contains("2 MB limit"));

        let v_chunked = err_client.check("pkg:npm/e3@1.0.0").await;
        assert!(v_chunked.blocked);
        assert!(v_chunked.detail.contains("2 MB limit"));

        let v_utf8 = err_client.check("pkg:npm/e4@1.0.0").await;
        assert!(v_utf8.blocked);
        assert!(v_utf8.detail.contains("invalid UTF-8"));

        let v_trunc = err_client.check("pkg:npm/e5@1.0.0").await;
        assert!(v_trunc.blocked);
        assert!(v_trunc.detail.contains("PURL API error:"));

        err_server.await.unwrap();

        // 3. Unreachable batch endpoint triggers request.send() error
        let unreachable_client = PurlClient::with_token_and_config(
            None,
            &|_| None,
            "http://127.0.0.1:1/batch".to_owned(),
            "http://127.0.0.1:1/filter".to_owned(),
            None,
            &[],
        )
        .unwrap();
        let v_conn = unreachable_client.check("pkg:npm/e6@1.0.0").await;
        assert!(v_conn.blocked);
        assert!(v_conn.detail.contains("PURL API error:"));

        // 4. Dropped batch waiter returns fallback error verdict
        let waiter_client = Arc::new(unreachable_client);
        *waiter_client.pending.lock().unwrap() = BatchState::Collecting {
            entries: Vec::new(),
        };
        let waiter_client_bg = waiter_client.clone();
        let waiter = tokio::spawn(async move {
            waiter_client_bg
                .enqueue_batch("pkg:npm/dropped@1.0.0".to_owned())
                .await
        });
        while !matches!(
            &*waiter_client.pending.lock().unwrap(),
            BatchState::Collecting { entries } if !entries.is_empty()
        ) {
            tokio::task::yield_now().await;
        }
        let dropped_entries = waiter_client.pending.lock().unwrap().drain_to_idle();
        drop(dropped_entries);
        let dropped_verdict = waiter.await.unwrap();
        assert!(dropped_verdict.blocked);
        assert_eq!(
            dropped_verdict.detail,
            "PURL API error: batch waiter dropped"
        );
    }

    #[test]
    fn filter_state_batch_state_and_verdict_kind_transitions() {
        let now = Instant::now();
        let mut filter_state = FilterState::default();
        assert!(filter_state.current_if_fresh().is_none());
        assert!(!filter_state.is_backing_off(now));

        filter_state.transition_backoff(now + Duration::from_secs(30));
        assert!(filter_state.current_if_fresh().is_none());
        assert!(filter_state.is_backing_off(now));
        assert!(!filter_state.is_backing_off(now + Duration::from_secs(31)));

        let short_wasm = crate::malware_filter::build_minimal_test_wasm(1, now_unix_secs() + 2, 2);
        let short_filter = MalwareFilter::from_wasm_bytes(&short_wasm, None).unwrap();
        let short_arc = filter_state.transition_ready(short_filter);
        while !short_arc.is_expired() {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(filter_state.current_if_fresh().is_none());

        let fresh_wasm =
            crate::malware_filter::build_minimal_test_wasm(1, now_unix_secs() + 3600, 2);
        let fresh_filter = MalwareFilter::from_wasm_bytes(&fresh_wasm, None).unwrap();
        let arc = filter_state.transition_ready(fresh_filter);
        assert!(Arc::ptr_eq(&filter_state.current_if_fresh().unwrap(), &arc));
        assert!(!filter_state.is_backing_off(now));

        let mut batch = BatchState::default();
        assert!(batch.drain_to_idle().is_empty());
        let (tx1, _rx1) = oneshot::channel();
        assert_eq!(
            batch.enqueue(("pkg:npm/a@1.0.0".to_owned(), tx1)),
            (true, false)
        );
        let (tx2, _rx2) = oneshot::channel();
        assert_eq!(
            batch.enqueue(("pkg:npm/b@1.0.0".to_owned(), tx2)),
            (false, false)
        );
        assert_eq!(batch.drain_to_idle().len(), 2);
        assert!(batch.drain_to_idle().is_empty());

        let allow = Verdict::allow("clean");
        assert_eq!(allow.kind(), VerdictKind::Allow);
        assert!(allow.cacheable);

        let warn = Verdict::warn("deprecated");
        assert_eq!(warn.kind(), VerdictKind::Warn);
        assert!(warn.cacheable);

        let block = Verdict::block("malware", false);
        assert_eq!(block.kind(), VerdictKind::Block);
        assert!(!block.cacheable);
    }

    #[tokio::test]
    async fn attaches_bearer_auth_only_for_https_socket_api_origin() {
        let dir = temp_test_dir("api-tls");
        fs::create_dir_all(&dir).unwrap();

        let certified =
            rcgen::generate_simple_self_signed(vec!["purl-api.socket.dev".to_owned()]).unwrap();
        let cert_pem_path = dir.join("socket-ca.pem");
        fs::write(&cert_pem_path, certified.cert.pem()).unwrap();

        let cert_der =
            tokio_rustls::rustls::pki_types::CertificateDer::from(certified.cert.der().to_vec());
        let key_der = tokio_rustls::rustls::pki_types::PrivateKeyDer::Pkcs8(
            tokio_rustls::rustls::pki_types::PrivatePkcs8KeyDer::from(
                certified.signing_key.serialize_der(),
            ),
        );
        let server_config = tokio_rustls::rustls::ServerConfig::builder_with_provider(Arc::new(
            tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert_der], key_der)
        .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server_config));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let tls_server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut tls = acceptor.accept(tcp).await.unwrap();
            let (headers, _) = read_http_request(&mut tls).await;
            assert!(
                headers
                    .to_ascii_lowercase()
                    .contains("authorization: bearer secret-socket-token")
            );
            let body = br#"{"_type":"artifact","inputPurl":"pkg:npm/lodash@4.17.21","type":"npm","alerts":[]}"#;
            tls.write_all(&http_response("200 OK", body)).await.unwrap();
            let _ = tls.shutdown().await;
        });

        let client = PurlClient::with_token_and_config(
            Some("secret-socket-token".to_owned()),
            &|key| match key {
                "SSL_CERT_FILE" => Some(cert_pem_path.clone().into_os_string()),
                _ => None,
            },
            format!("https://purl-api.socket.dev:{}/batch", addr.port()),
            "http://127.0.0.1:1/filter".to_owned(),
            None,
            &[("purl-api.socket.dev", addr)],
        )
        .unwrap();

        let verdict = client.check("pkg:npm/lodash@4.17.21").await;
        assert!(!verdict.blocked);
        assert_eq!(verdict.detail, "no known malware");
        tls_server.await.unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
