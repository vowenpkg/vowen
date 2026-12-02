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
pub const MALWARE_CHECKS_URL: &str = "https://purl-api.socket.dev/v1/packages/malware/checks";
pub const ORG_CHECKS_BASE_URL: &str = "https://api.socket.dev";
const CLEAN_CACHE_TTL_SECS: u64 = 15 * 60;
const ACTIONABLE_CACHE_TTL_SECS: u64 = 5 * 60;
const FILTER_RETRY_BACKOFF: Duration = Duration::from_secs(60);
const ENDPOINT_RETRY_BACKOFF: Duration = Duration::from_secs(60);
const CACHE_LIMIT: usize = 2_000;
const MAX_RESPONSE_BYTES: usize = 2_000_000;
const MAX_CHECK_PURL_BYTES: usize = 2_048;
const MAX_CHECK_REQUEST_BYTES: usize = 256 * 1024;
const BATCH_WINDOW: Duration = Duration::from_millis(15);
const BATCH_MAX_SIZE: usize = 100;

type BatchEntry = (String, oneshot::Sender<Verdict>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PurlEcosystem {
    Npm,
    Pypi,
    Other,
}

impl PurlEcosystem {
    fn from_purl(purl: &str) -> Self {
        let Some(rest) = purl.strip_prefix("pkg:") else {
            return Self::Other;
        };
        let Some((ecosystem, _)) = rest.split_once('/') else {
            return Self::Other;
        };
        if ecosystem.eq_ignore_ascii_case("npm") {
            Self::Npm
        } else if ecosystem.eq_ignore_ascii_case("pypi") {
            Self::Pypi
        } else {
            Self::Other
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CheckRoute {
    OrgPolicy,
    MalwareChecks,
    PurlBatch,
}

#[derive(Default)]
enum EndpointAvailability {
    #[default]
    Available,
    BackingOff {
        retry_at: Instant,
    },
}

impl EndpointAvailability {
    fn is_available(&self, now: Instant) -> bool {
        match self {
            Self::Available => true,
            Self::BackingOff { retry_at } => now >= *retry_at,
        }
    }

    fn mark_available(&mut self) {
        *self = Self::Available;
    }

    fn mark_unavailable(&mut self, retry_at: Instant) {
        *self = Self::BackingOff { retry_at };
    }
}

enum MalwareChecksOutcome {
    Verdicts {
        verdicts: HashMap<String, Verdict>,
        unsupported: Vec<String>,
    },
    EndpointUnavailable,
    Error(String),
}

struct ApiEndpoints {
    batch_url: String,
    filter_url: String,
    malware_checks_url: Option<String>,
    org_checks_base_url: String,
}

impl ApiEndpoints {
    fn production() -> Self {
        Self {
            batch_url: API_URL.to_owned(),
            filter_url: crate::malware_filter::MALWARE_FILTER_URL.to_owned(),
            malware_checks_url: Some(MALWARE_CHECKS_URL.to_owned()),
            org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
        }
    }
}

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
                let batch_full = entries.len() == BATCH_MAX_SIZE;
                *self = Self::Collecting { entries };
                (true, batch_full)
            }
            Self::Collecting { entries } => {
                entries.push(entry);
                let batch_full = entries.len() == BATCH_MAX_SIZE;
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

    pub fn allow_uncacheable(detail: impl Into<String>) -> Self {
        Self {
            blocked: false,
            warning: false,
            detail: detail.into(),
            cacheable: false,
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

    pub fn warn_uncacheable(detail: impl Into<String>) -> Self {
        Self {
            blocked: false,
            warning: true,
            detail: detail.into(),
            cacheable: false,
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
    entries.retain(|_, item| item.expires_at_secs > now && item.verdict.cacheable);
    entries
}

fn save_verdict_cache(path: &Path, entries: &HashMap<String, CachedVerdict>) {
    if let Ok(bytes) = serde_json::to_vec(entries) {
        let _ = write_file_atomic(path, &bytes);
    }
}

fn non_empty_env(
    get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    key: &str,
) -> Option<String> {
    get_env(key)
        .and_then(|value| value.into_string().ok())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn partition_valid_check_purls(
    purls: Vec<String>,
    api_label: &str,
    verdicts: &mut HashMap<String, Verdict>,
) -> Vec<String> {
    let mut valid = Vec::with_capacity(purls.len());
    for purl in purls {
        if purl.is_empty() || purl.len() > MAX_CHECK_PURL_BYTES {
            verdicts.insert(
                purl,
                Verdict::block(
                    format!(
                        "{api_label}: PURL length must be 1..={MAX_CHECK_PURL_BYTES} characters"
                    ),
                    false,
                ),
            );
        } else {
            valid.push(purl);
        }
    }
    valid
}

fn chunk_check_purls(purls: &[String], max_items: usize, max_bytes: usize) -> Vec<&[String]> {
    // JSON envelope: `{"packages":[` (13 bytes) + `]}` (2 bytes).
    const ENVELOPE_BYTES: usize = 15;
    // Per entry: `{"purl":` (8 bytes) + serialized JSON string + `}` (1 byte).
    const ENTRY_OVERHEAD_BYTES: usize = 9;

    let mut chunks = Vec::new();
    let mut start = 0;
    while start < purls.len() {
        let mut end = start;
        let mut bytes = ENVELOPE_BYTES;
        while end < purls.len() && (end - start) < max_items {
            let purl_json_len = serde_json::to_string(&purls[end])
                .map_or(purls[end].len() + 2, |encoded| encoded.len());
            let entry_bytes = ENTRY_OVERHEAD_BYTES + purl_json_len + usize::from(end > start);
            if end > start && bytes + entry_bytes > max_bytes {
                break;
            }
            bytes += entry_bytes;
            end += 1;
        }
        chunks.push(&purls[start..end]);
        start = end;
    }
    chunks
}

fn validate_org_slug(raw: &str) -> Result<String, String> {
    let slug = raw.trim();
    if slug.is_empty()
        || slug == "."
        || slug == ".."
        || slug.len() > 256
        || slug.bytes().any(|b| {
            b.is_ascii_control()
                || b.is_ascii_whitespace()
                || matches!(b, b'/' | b'\\' | b'?' | b'#' | b'%')
        })
    {
        return Err(format!("Invalid Socket organization slug: {raw:?}"));
    }
    Ok(slug.to_owned())
}

fn build_org_checks_url(base_url: &str, org_slug: &str) -> Result<Url, String> {
    let slug = validate_org_slug(org_slug)?;
    let mut url = Url::parse(base_url).map_err(|error| format!("Org policy API error: {error}"))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|()| "Org policy API error: base URL cannot be a base".to_owned())?;
        segments.pop_if_empty();
        segments.extend(["v1", "orgs", slug.as_str(), "packages", "checks"]);
    }
    Ok(url)
}

async fn read_bounded_utf8_body(
    response: reqwest::Response,
    label: &str,
) -> Result<String, String> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_RESPONSE_BYTES as u64)
    {
        return Err(format!("{label}: response exceeded the 2 MB limit"));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| format!("{label}: {error}"))?;
    if body.len() > MAX_RESPONSE_BYTES {
        return Err(format!("{label}: response exceeded the 2 MB limit"));
    }
    String::from_utf8(body.to_vec()).map_err(|_| format!("{label}: invalid UTF-8 response"))
}

pub struct PurlClient {
    http: Client,
    token: Option<String>,
    org_slug: Option<String>,
    api_url: String,
    filter_url: String,
    malware_checks_url: Option<String>,
    org_checks_base_url: String,
    cache_dir: Option<PathBuf>,
    verdict_cache_path: Option<PathBuf>,
    cache: Mutex<HashMap<String, CachedVerdict>>,
    in_flight: tokio::sync::Mutex<HashMap<String, Arc<OnceCell<Verdict>>>>,
    pending: Mutex<BatchState>,
    batch_full: Notify,
    filter_state: tokio::sync::Mutex<FilterState>,
    malware_checks_state: Mutex<EndpointAvailability>,
}

impl PurlClient {
    pub fn validate_env_org_slug() -> Result<(), String> {
        Self::validate_env_org_slug_with(&|key| std::env::var_os(key))
    }

    fn validate_env_org_slug_with(
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    ) -> Result<(), String> {
        if let Some(slug) = non_empty_env(get_env, "SOCKET_CLI_ORG_SLUG")
            .or_else(|| non_empty_env(get_env, "SOCKET_ORG_SLUG"))
        {
            validate_org_slug(&slug)?;
        }
        Ok(())
    }

    pub fn new() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::new_with_env(&|key| std::env::var_os(key))
    }

    fn new_with_env(
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let token = non_empty_env(get_env, "SOCKET_API_TOKEN")
            .or_else(|| non_empty_env(get_env, "SOCKET_API_KEY"));
        let org_slug = non_empty_env(get_env, "SOCKET_CLI_ORG_SLUG")
            .or_else(|| non_empty_env(get_env, "SOCKET_ORG_SLUG"));
        Self::with_endpoints_config(
            token,
            org_slug,
            get_env,
            ApiEndpoints::production(),
            default_cache_dir(),
            &[],
        )
    }

    pub fn with_token(
        token: Option<String>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::with_token_and_org(token, None)
    }

    pub fn with_token_and_org(
        token: Option<String>,
        org_slug: Option<String>,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::with_endpoints_config(
            token,
            org_slug,
            &|key| std::env::var_os(key),
            ApiEndpoints::production(),
            default_cache_dir(),
            &[],
        )
    }

    #[cfg(test)]
    fn with_token_and_config(
        token: Option<String>,
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
        api_url: String,
        filter_url: String,
        cache_dir: Option<PathBuf>,
        resolve_overrides: &[(&str, std::net::SocketAddr)],
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::with_endpoints_config(
            token,
            None,
            get_env,
            ApiEndpoints {
                batch_url: api_url,
                filter_url,
                malware_checks_url: None,
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            cache_dir,
            resolve_overrides,
        )
    }

    fn with_endpoints_config(
        token: Option<String>,
        org_slug: Option<String>,
        get_env: &dyn Fn(&str) -> Option<std::ffi::OsString>,
        endpoints: ApiEndpoints,
        cache_dir: Option<PathBuf>,
        resolve_overrides: &[(&str, std::net::SocketAddr)],
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let token = token
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        let org_slug = match org_slug
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
        {
            Some(slug) => Some(validate_org_slug(&slug)?),
            None => None,
        };
        let mut builder = Client::builder()
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(10));
        if !resolve_overrides.is_empty() {
            builder = builder.no_proxy();
        }
        for &(host, addr) in resolve_overrides {
            builder = builder.resolve(host, addr);
        }
        let mut certificates = Vec::new();
        let mut paths = std::collections::HashSet::new();
        for key in [
            "SSL_CERT_FILE",
            "NODE_EXTRA_CA_CERTS",
            "MISE_EXTRA_CA_CERTS",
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
        let scope = match (token.as_deref(), org_slug.as_deref()) {
            (Some(value), Some(slug)) => format!(
                "{:x}",
                Sha256::digest(format!("{value}\0{slug}").as_bytes())
            )[..12]
                .to_owned(),
            (Some(value), None) => {
                format!("{:x}", Sha256::digest(value.as_bytes()))[..12].to_owned()
            }
            (None, _) => "anon".to_owned(),
        };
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
            org_slug,
            api_url: endpoints.batch_url,
            filter_url: endpoints.filter_url,
            malware_checks_url: endpoints.malware_checks_url,
            org_checks_base_url: endpoints.org_checks_base_url,
            cache_dir,
            verdict_cache_path,
            cache: Mutex::new(initial_cache),
            in_flight: tokio::sync::Mutex::new(HashMap::new()),
            pending: Mutex::new(BatchState::default()),
            batch_full: Notify::new(),
            filter_state: tokio::sync::Mutex::new(FilterState::default()),
            malware_checks_state: Mutex::new(EndpointAvailability::default()),
        })
    }

    fn org_policy_active(&self) -> bool {
        self.token.is_some() && self.org_slug.is_some()
    }

    fn route_for_purl(&self, purl: &str, now: Instant) -> CheckRoute {
        let ecosystem = PurlEcosystem::from_purl(purl);
        if self.org_policy_active() && matches!(ecosystem, PurlEcosystem::Npm | PurlEcosystem::Pypi)
        {
            return CheckRoute::OrgPolicy;
        }
        if self.token.is_none()
            && ecosystem == PurlEcosystem::Npm
            && self.malware_checks_url.is_some()
            && self
                .malware_checks_state
                .lock()
                .expect("malware checks state poisoned")
                .is_available(now)
        {
            return CheckRoute::MalwareChecks;
        }
        CheckRoute::PurlBatch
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
        let ecosystem = PurlEcosystem::from_purl(purl);
        let bypass_cache = self.org_policy_active()
            && matches!(ecosystem, PurlEcosystem::Npm | PurlEcosystem::Pypi);
        let now = now_unix_secs();
        if !bypass_cache
            && let Some(entry) = self.cache.lock().expect("cache poisoned").get(purl)
            && entry.expires_at_secs > now
            && entry.verdict.cacheable
        {
            return entry.verdict.clone();
        }
        // Only short-circuit with the local malware-only WASM filter for
        // unauthenticated npm lookups within the v1 API PURL length limit;
        // authenticated / org-policy sessions evaluate broader organization
        // policy rules, and oversized PURLs must not bypass length validation.
        if self.token.is_none()
            && ecosystem == PurlEcosystem::Npm
            && !purl.is_empty()
            && purl.len() <= MAX_CHECK_PURL_BYTES
            && self.check_local_malware_filter(purl).await == FilterResult::NoFilterMatch
        {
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
            let verdicts = self.dispatch_batch(&unique_purls).await;
            for (item_purl, sender) in entries {
                let verdict = verdicts.get(&item_purl).cloned().unwrap_or_else(|| {
                    Verdict::block(format!("PURL API error: no result for {item_purl}"), false)
                });
                let _ = sender.send(verdict);
            }
        }
        rx.await
            .unwrap_or_else(|_| Verdict::block("PURL API error: batch waiter dropped", false))
    }

    async fn dispatch_batch(&self, unique_purls: &[String]) -> HashMap<String, Verdict> {
        let now = Instant::now();
        let mut org_purls = Vec::new();
        let mut malware_purls = Vec::new();
        let mut batch_purls = Vec::new();
        for purl in unique_purls {
            match self.route_for_purl(purl, now) {
                CheckRoute::OrgPolicy => org_purls.push(purl.clone()),
                CheckRoute::MalwareChecks => malware_purls.push(purl.clone()),
                CheckRoute::PurlBatch => batch_purls.push(purl.clone()),
            }
        }
        let mut verdicts = HashMap::with_capacity(unique_purls.len());
        if !org_purls.is_empty() {
            let valid_org_purls =
                partition_valid_check_purls(org_purls, "Org policy API error", &mut verdicts);
            if !valid_org_purls.is_empty() {
                for chunk in
                    chunk_check_purls(&valid_org_purls, BATCH_MAX_SIZE, MAX_CHECK_REQUEST_BYTES)
                {
                    match self.request_org_checks(chunk).await {
                        Ok(found) => verdicts.extend(found),
                        Err(error) => {
                            for purl in chunk {
                                verdicts.insert(purl.clone(), Verdict::block(error.clone(), false));
                            }
                        }
                    }
                }
            }
        }
        if !malware_purls.is_empty() {
            let valid_malware_purls = partition_valid_check_purls(
                malware_purls,
                "Malware checks API error",
                &mut verdicts,
            );
            if !valid_malware_purls.is_empty() {
                let mut chunks = chunk_check_purls(
                    &valid_malware_purls,
                    BATCH_MAX_SIZE,
                    MAX_CHECK_REQUEST_BYTES,
                )
                .into_iter();
                while let Some(chunk) = chunks.next() {
                    match self.request_malware_checks(chunk).await {
                        MalwareChecksOutcome::Verdicts {
                            verdicts: found,
                            unsupported,
                        } => {
                            self.malware_checks_state
                                .lock()
                                .expect("malware checks state poisoned")
                                .mark_available();
                            verdicts.extend(found);
                            batch_purls.extend(unsupported);
                        }
                        MalwareChecksOutcome::EndpointUnavailable => {
                            self.malware_checks_state
                                .lock()
                                .expect("malware checks state poisoned")
                                .mark_unavailable(Instant::now() + ENDPOINT_RETRY_BACKOFF);
                            batch_purls.extend(chunk.iter().cloned());
                            for remaining in chunks {
                                batch_purls.extend(remaining.iter().cloned());
                            }
                            break;
                        }
                        MalwareChecksOutcome::Error(error) => {
                            for purl in chunk {
                                verdicts.insert(purl.clone(), Verdict::block(error.clone(), false));
                            }
                        }
                    }
                }
            }
        }
        if !batch_purls.is_empty() {
            for chunk in batch_purls.chunks(BATCH_MAX_SIZE) {
                match self.request_batch(chunk).await {
                    Ok(found) => verdicts.extend(found),
                    Err(error) => {
                        for purl in chunk {
                            verdicts.insert(purl.clone(), Verdict::block(error.clone(), false));
                        }
                    }
                }
            }
        }
        verdicts
    }

    async fn request_malware_checks(&self, purls: &[String]) -> MalwareChecksOutcome {
        let Some(endpoint) = self.malware_checks_url.as_deref() else {
            return MalwareChecksOutcome::EndpointUnavailable;
        };
        let url = match Url::parse(endpoint) {
            Ok(url) => url,
            Err(error) => {
                return MalwareChecksOutcome::Error(format!("Malware checks API error: {error}"));
            }
        };
        let packages: Vec<Value> = purls
            .iter()
            .map(|purl| serde_json::json!({ "purl": purl }))
            .collect();
        // Public malware checks endpoint is strictly unauthenticated.
        let response = match self
            .http
            .post(url)
            .header("accept", "application/json")
            .header("user-agent", "vowen-purl-guard/0.1.0")
            .json(&serde_json::json!({ "packages": packages }))
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => {
                return MalwareChecksOutcome::Error(format!("Malware checks API error: {error}"));
            }
        };
        if matches!(
            response.status(),
            reqwest::StatusCode::NOT_FOUND
                | reqwest::StatusCode::METHOD_NOT_ALLOWED
                | reqwest::StatusCode::NOT_IMPLEMENTED
        ) {
            return MalwareChecksOutcome::EndpointUnavailable;
        }
        if !response.status().is_success() {
            return MalwareChecksOutcome::Error(format!(
                "Malware checks API error: HTTP {}",
                response.status()
            ));
        }
        let text = match read_bounded_utf8_body(response, "Malware checks API error").await {
            Ok(text) => text,
            Err(error) => return MalwareChecksOutcome::Error(error),
        };
        match parse_malware_checks_response(&text, purls) {
            Ok((verdicts, unsupported)) => MalwareChecksOutcome::Verdicts {
                verdicts,
                unsupported,
            },
            Err(error) => MalwareChecksOutcome::Error(error),
        }
    }

    async fn request_org_checks(
        &self,
        purls: &[String],
    ) -> Result<HashMap<String, Verdict>, String> {
        let org_slug = self.org_slug.as_deref().ok_or_else(|| {
            "Org policy API error: organization slug is not configured".to_owned()
        })?;
        let url = build_org_checks_url(&self.org_checks_base_url, org_slug)?;
        let socket_api_origin = url.scheme() == "https" && url.host_str() == Some("api.socket.dev");
        let packages: Vec<Value> = purls
            .iter()
            .map(|purl| serde_json::json!({ "purl": purl }))
            .collect();
        let mut request = self
            .http
            .post(url)
            .header("accept", "application/json")
            .header("user-agent", "vowen-purl-guard/0.1.0")
            .json(&serde_json::json!({ "packages": packages }));
        // Never attach the Socket credential to a configurable registry or
        // caller-selected endpoint. This request has one fixed Socket origin.
        if socket_api_origin && let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let response = request
            .send()
            .await
            .map_err(|error| format!("Org policy API error: {error}"))?;
        if !response.status().is_success() {
            return Err(format!("Org policy API error: HTTP {}", response.status()));
        }
        let text = read_bounded_utf8_body(response, "Org policy API error").await?;
        parse_org_checks_response(&text, purls, org_slug)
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
        let text = read_bounded_utf8_body(response, "PURL API error").await?;
        parse_batch_response(&text, purls)
    }
}

fn format_malware_findings(findings: &[Value], reason_codes: &[Value]) -> String {
    let mut parts = Vec::new();
    for finding in findings {
        let code = finding
            .get("code")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let scope = finding
            .get("scope")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let url = finding
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let description = ["description", "message"].into_iter().find_map(|key| {
            finding
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
        match (code, scope, url, description) {
            (Some(c), Some(s), Some(u), _) => parts.push(format!("{c} ({s}): {u}")),
            (Some(c), Some(s), None, _) => parts.push(format!("{c} ({s})")),
            (Some(c), None, Some(u), _) => parts.push(format!("{c}: {u}")),
            (_, _, _, Some(d)) => parts.push(d.to_owned()),
            (Some(c), None, None, None) => parts.push(c.to_owned()),
            _ => {}
        }
    }
    if !parts.is_empty() {
        return parts.join("; ");
    }
    let codes: Vec<&str> = reason_codes
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    if !codes.is_empty() {
        return codes.join(", ");
    }
    "confirmed malware".to_owned()
}

fn parse_malware_checks_response(
    body: &str,
    requested: &[String],
) -> Result<(HashMap<String, Verdict>, Vec<String>), String> {
    let parsed: Value = serde_json::from_str(body)
        .map_err(|_| "Malware checks API error: invalid JSON response".to_owned())?;
    if parsed
        .get("context")
        .and_then(|ctx| ctx.get("reuse"))
        .and_then(Value::as_str)
        != Some("none")
    {
        return Err("Malware checks API error: missing or invalid context.reuse".to_owned());
    }
    let results = parsed
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| "Malware checks API error: missing results array".to_owned())?;
    if results.len() != requested.len() {
        return Err("Malware checks API error: result count did not match request".to_owned());
    }
    let mut verdicts = HashMap::with_capacity(requested.len());
    let mut unsupported = Vec::new();
    for (idx, item) in results.iter().enumerate() {
        let expected_purl = &requested[idx];
        let item_index = item
            .get("index")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok());
        let input_purl = item.get("inputPurl").and_then(Value::as_str);
        if item_index != Some(idx) || input_purl != Some(expected_purl.as_str()) {
            return Err(
                "Malware checks API error: response did not match the requested PURL".to_owned(),
            );
        }
        let findings = item
            .get("findings")
            .and_then(Value::as_array)
            .ok_or_else(|| "Malware checks API error: missing findings array".to_owned())?;
        let reason_codes = item
            .get("reasonCodes")
            .and_then(Value::as_array)
            .ok_or_else(|| "Malware checks API error: missing reasonCodes array".to_owned())?;
        let status = item
            .get("status")
            .and_then(Value::as_str)
            .ok_or_else(|| "Malware checks API error: missing status".to_owned())?;
        match status {
            "confirmed_malware" => {
                let detail = format_malware_findings(findings, reason_codes);
                verdicts.insert(expected_purl.clone(), Verdict::block(detail, false));
            }
            "no_known_malware" => {
                if !findings.is_empty() {
                    let detail = format_malware_findings(findings, reason_codes);
                    verdicts.insert(expected_purl.clone(), Verdict::block(detail, false));
                } else {
                    // Endpoint declares context.reuse = "none": never persist/cache.
                    verdicts.insert(
                        expected_purl.clone(),
                        Verdict::allow_uncacheable("no known malware"),
                    );
                }
            }
            "unsupported" => {
                unsupported.push(expected_purl.clone());
            }
            "unknown" | "error" => {
                let codes: Vec<&str> = reason_codes
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .collect();
                let detail = if codes.is_empty() {
                    format!("incomplete malware verdict ({status})")
                } else {
                    format!(
                        "incomplete malware verdict ({status}: {})",
                        codes.join(", ")
                    )
                };
                verdicts.insert(expected_purl.clone(), Verdict::block(detail, false));
            }
            _ => {
                return Err(format!("Malware checks API error: unknown status {status}"));
            }
        }
    }
    Ok((verdicts, unsupported))
}

fn format_org_reasons(reasons: &[Value]) -> String {
    let mut parts = Vec::new();
    for reason in reasons {
        if let Some(text) = reason.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(text.to_owned());
            continue;
        }
        let code = reason
            .get("code")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let alert_type = ["alertType", "type"].into_iter().find_map(|key| {
            reason
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
        let label = match (code, alert_type) {
            (Some(c), Some(a)) if c != a => Some(format!("{c} ({a})")),
            (Some(c), _) => Some(c.to_owned()),
            (None, Some(a)) => Some(a.to_owned()),
            (None, None) => None,
        };
        let message = ["message", "description", "detail"]
            .into_iter()
            .find_map(|key| {
                reason
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
        match (label, message) {
            (Some(l), Some(m)) => parts.push(format!("{l}: {m}")),
            (None, Some(m)) => parts.push(m.to_owned()),
            (Some(l), None) => parts.push(l),
            (None, None) => {}
        }
    }
    parts.join("; ")
}

fn format_incomplete_org_verdict(
    action: &str,
    status: &str,
    coverage_complete: bool,
    coverage_reason: Option<&str>,
    freshness_state: &str,
    reasons: &[Value],
) -> String {
    let mut signals = vec![format!("action={action}"), format!("status={status}")];
    if !coverage_complete {
        if let Some(reason) = coverage_reason {
            signals.push(format!("coverage={reason}"));
        } else {
            signals.push("coverage=incomplete".to_owned());
        }
    } else if let Some(reason) = coverage_reason {
        signals.push(format!("coverage={reason}"));
    }
    if freshness_state != "current" {
        signals.push(format!("freshness={freshness_state}"));
    }
    let reason_text = format_org_reasons(reasons);
    if reason_text.is_empty() {
        format!("incomplete org policy verdict ({})", signals.join(", "))
    } else {
        format!(
            "incomplete org policy verdict ({}; {reason_text})",
            signals.join(", ")
        )
    }
}

fn parse_org_checks_response(
    body: &str,
    requested: &[String],
    expected_org_slug: &str,
) -> Result<HashMap<String, Verdict>, String> {
    let parsed: Value = serde_json::from_str(body)
        .map_err(|_| "Org policy API error: invalid JSON response".to_owned())?;
    let context = parsed
        .get("context")
        .and_then(Value::as_object)
        .ok_or_else(|| "Org policy API error: missing context object".to_owned())?;
    if context.get("mode").and_then(Value::as_str) != Some("organization") {
        return Err("Org policy API error: unexpected context.mode".to_owned());
    }
    if !context
        .get("organizationSlug")
        .and_then(Value::as_str)
        .is_some_and(|slug| slug.eq_ignore_ascii_case(expected_org_slug))
    {
        return Err(
            "Org policy API error: response organization did not match requested organization"
                .to_owned(),
        );
    }
    let results = parsed
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| "Org policy API error: missing results array".to_owned())?;
    if results.len() != requested.len() {
        return Err("Org policy API error: result count did not match request".to_owned());
    }
    let mut verdicts = HashMap::with_capacity(requested.len());
    for (idx, item) in results.iter().enumerate() {
        let expected_purl = &requested[idx];
        let item_index = item
            .get("index")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok());
        let input_purl = item.get("inputPurl").and_then(Value::as_str);
        if item_index != Some(idx) || input_purl != Some(expected_purl.as_str()) {
            return Err(
                "Org policy API error: response did not match the requested PURL".to_owned(),
            );
        }
        let status = item
            .get("status")
            .and_then(Value::as_str)
            .ok_or_else(|| "Org policy API error: missing status".to_owned())?;
        let action = item
            .get("action")
            .and_then(Value::as_str)
            .ok_or_else(|| "Org policy API error: missing action".to_owned())?;
        let reasons = item
            .get("reasons")
            .and_then(Value::as_array)
            .ok_or_else(|| "Org policy API error: missing reasons array".to_owned())?;
        let coverage = item
            .get("coverage")
            .and_then(Value::as_object)
            .ok_or_else(|| "Org policy API error: missing coverage object".to_owned())?;
        let coverage_complete = coverage
            .get("complete")
            .and_then(Value::as_bool)
            .ok_or_else(|| "Org policy API error: missing coverage.complete".to_owned())?;
        let coverage_reason = match coverage.get("reason") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim()),
            Some(Value::String(_)) => None,
            Some(_) => {
                return Err("Org policy API error: malformed coverage.reason".to_owned());
            }
        };
        let freshness_state = item
            .get("freshness")
            .and_then(|f| f.get("state"))
            .and_then(Value::as_str)
            .ok_or_else(|| "Org policy API error: missing freshness.state".to_owned())?;

        // Org policy responses specify `Cache-Control: private, no-store`, so
        // every org-policy verdict stays uncacheable.
        let verdict = match action {
            "block" => {
                // A blocking result remains blocking even when other artifacts are incomplete.
                let detail = format_org_reasons(reasons);
                let detail = if detail.is_empty() {
                    "blocked by organization policy".to_owned()
                } else {
                    detail
                };
                Verdict::block(detail, false)
            }
            "allow" | "monitor" | "warn" => {
                let complete = status == "complete"
                    && coverage_complete
                    && coverage_reason.is_none()
                    && freshness_state == "current";
                if !complete {
                    Verdict::block(
                        format_incomplete_org_verdict(
                            action,
                            status,
                            coverage_complete,
                            coverage_reason,
                            freshness_state,
                            reasons,
                        ),
                        false,
                    )
                } else if action == "warn" {
                    let detail = format_org_reasons(reasons);
                    let detail = if detail.is_empty() {
                        "warning from organization policy".to_owned()
                    } else {
                        detail
                    };
                    Verdict::warn_uncacheable(detail)
                } else if action == "monitor" {
                    Verdict::allow_uncacheable("monitored by organization policy")
                } else {
                    Verdict::allow_uncacheable("allowed by organization policy")
                }
            }
            "indeterminate" => Verdict::block(
                format_incomplete_org_verdict(
                    action,
                    status,
                    coverage_complete,
                    coverage_reason,
                    freshness_state,
                    reasons,
                ),
                false,
            ),
            _ => {
                return Err(format!("Org policy API error: unknown action {action}"));
            }
        };
        verdicts.insert(expected_purl.clone(), verdict);
    }
    Ok(verdicts)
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
            ("NODE_EXTRA_CA_CERTS", cert_path.clone().into_os_string()),
            ("MISE_EXTRA_CA_CERTS", cert_path.into_os_string()),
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
        entries.insert(
            "pkg:npm/uncacheable@1.0.0".to_owned(),
            CachedVerdict {
                expires_at_secs: now + 600,
                verdict: Verdict::allow_uncacheable("no-store"),
            },
        );
        save_verdict_cache(&path, &entries);
        let loaded = load_verdict_cache(&path);
        assert!(loaded.contains_key("pkg:npm/fresh@1.0.0"));
        assert!(!loaded.contains_key("pkg:npm/stale@1.0.0"));
        assert!(!loaded.contains_key("pkg:npm/uncacheable@1.0.0"));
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

    #[test]
    fn validates_org_slugs_builds_urls_and_resolves_check_routes() {
        assert_eq!(
            PurlEcosystem::from_purl("pkg:npm/lodash@4.17.21"),
            PurlEcosystem::Npm
        );
        assert_eq!(
            PurlEcosystem::from_purl("pkg:NPM/%40scope/pkg@1.0.0"),
            PurlEcosystem::Npm
        );
        assert_eq!(
            PurlEcosystem::from_purl("pkg:pypi/requests@2.32.0"),
            PurlEcosystem::Pypi
        );
        assert_eq!(
            PurlEcosystem::from_purl("pkg:PyPI/flask@3.0.0"),
            PurlEcosystem::Pypi
        );
        assert_eq!(
            PurlEcosystem::from_purl("pkg:cargo/serde@1.0.228"),
            PurlEcosystem::Other
        );
        assert_eq!(PurlEcosystem::from_purl("not-a-purl"), PurlEcosystem::Other);
        assert_eq!(PurlEcosystem::from_purl("pkg:npm"), PurlEcosystem::Other);

        assert_eq!(validate_org_slug("example-team").unwrap(), "example-team");
        assert_eq!(validate_org_slug("  acme_1.org  ").unwrap(), "acme_1.org");
        for bad in [
            "",
            "   ",
            ".",
            "..",
            "../admin",
            "a/b",
            "a\\b",
            "org?x=1",
            "org#frag",
            "org%2fsub",
            "has space",
            "ctrl\nchar",
        ] {
            assert!(
                validate_org_slug(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
        assert!(validate_org_slug(&"a".repeat(257)).is_err());

        assert_eq!(
            build_org_checks_url("https://api.socket.dev", "example-team")
                .unwrap()
                .as_str(),
            "https://api.socket.dev/v1/orgs/example-team/packages/checks"
        );
        assert_eq!(
            build_org_checks_url("https://api.socket.dev/", "example-team")
                .unwrap()
                .as_str(),
            "https://api.socket.dev/v1/orgs/example-team/packages/checks"
        );
        assert!(build_org_checks_url("mailto:test@example.com", "example-team").is_err());

        let now = Instant::now();
        let mut availability = EndpointAvailability::default();
        assert!(availability.is_available(now));
        availability.mark_unavailable(now + Duration::from_secs(60));
        assert!(!availability.is_available(now));
        assert!(availability.is_available(now + Duration::from_secs(60)));
        availability.mark_available();
        assert!(availability.is_available(now));

        let anon = PurlClient::with_token_and_org(None, None).unwrap();
        assert_eq!(
            anon.route_for_purl("pkg:npm/lodash@4.17.21", now),
            CheckRoute::MalwareChecks
        );
        assert_eq!(
            anon.route_for_purl("pkg:pypi/requests@2.32.0", now),
            CheckRoute::PurlBatch
        );
        assert_eq!(
            anon.route_for_purl("pkg:cargo/serde@1.0.228", now),
            CheckRoute::PurlBatch
        );
        anon.malware_checks_state
            .lock()
            .unwrap()
            .mark_unavailable(now + Duration::from_secs(60));
        assert_eq!(
            anon.route_for_purl("pkg:npm/lodash@4.17.21", now),
            CheckRoute::PurlBatch
        );
        assert_eq!(
            anon.route_for_purl("pkg:npm/lodash@4.17.21", now + Duration::from_secs(61)),
            CheckRoute::MalwareChecks
        );

        // Org slug without token does not enable org-policy mode.
        let org_without_token =
            PurlClient::with_token_and_org(None, Some("example-team".to_owned())).unwrap();
        assert!(!org_without_token.org_policy_active());
        assert_eq!(
            org_without_token.route_for_purl("pkg:npm/lodash@4.17.21", now),
            CheckRoute::MalwareChecks
        );

        // Token without org slug stays on authenticated /batch.
        let token_only = PurlClient::with_token_and_org(Some("tok".to_owned()), None).unwrap();
        assert!(!token_only.org_policy_active());
        assert_eq!(
            token_only.route_for_purl("pkg:npm/lodash@4.17.21", now),
            CheckRoute::PurlBatch
        );

        // Token + org slug routes npm and PyPI to org policy, other ecosystems to /batch.
        let org_client =
            PurlClient::with_token_and_org(Some("tok".to_owned()), Some("example-team".to_owned()))
                .unwrap();
        assert!(org_client.org_policy_active());
        assert_eq!(
            org_client.route_for_purl("pkg:npm/lodash@4.17.21", now),
            CheckRoute::OrgPolicy
        );
        assert_eq!(
            org_client.route_for_purl("pkg:pypi/requests@2.32.0", now),
            CheckRoute::OrgPolicy
        );
        assert_eq!(
            org_client.route_for_purl("pkg:cargo/serde@1.0.228", now),
            CheckRoute::PurlBatch
        );

        // Env precedence for org slug and cache scoping.
        let from_env = |entries: &[(&str, &str)]| {
            let map: HashMap<&str, std::ffi::OsString> = entries
                .iter()
                .map(|(k, v)| (*k, std::ffi::OsString::from(v)))
                .collect();
            PurlClient::new_with_env(&|key| map.get(key).cloned())
        };
        let cli_org = from_env(&[
            ("SOCKET_API_TOKEN", "tok-1"),
            ("SOCKET_CLI_ORG_SLUG", "cli-team"),
            ("SOCKET_ORG_SLUG", "env-team"),
        ])
        .unwrap();
        assert_eq!(cli_org.org_slug.as_deref(), Some("cli-team"));
        let env_org = from_env(&[
            ("SOCKET_API_TOKEN", "tok-1"),
            ("SOCKET_ORG_SLUG", "env-team"),
        ])
        .unwrap();
        assert_eq!(env_org.org_slug.as_deref(), Some("env-team"));
        assert_ne!(cli_org.verdict_cache_path, env_org.verdict_cache_path);
        assert!(from_env(&[("SOCKET_ORG_SLUG", "../escape")]).is_err());

        let allow_uc = Verdict::allow_uncacheable("clean");
        assert_eq!(allow_uc.kind(), VerdictKind::Allow);
        assert!(!allow_uc.cacheable);
        let warn_uc = Verdict::warn_uncacheable("caution");
        assert_eq!(warn_uc.kind(), VerdictKind::Warn);
        assert!(!warn_uc.cacheable);
    }

    #[test]
    fn parses_v1_malware_checks_responses_and_rejects_malformed_payloads() {
        let p_clean = "pkg:npm/lodash@4.17.21";
        let p_bad = "pkg:npm/evil@1.0.0";
        let p_unknown = "pkg:npm/mystery@1.0.0";
        let p_err = "pkg:npm/broken@1.0.0";
        let p_unsup = "pkg:npm/weird@1.0.0";
        let requested = vec![
            p_clean.to_owned(),
            p_bad.to_owned(),
            p_unknown.to_owned(),
            p_err.to_owned(),
            p_unsup.to_owned(),
        ];
        let body = serde_json::json!({
            "context": { "reuse": "none" },
            "results": [
                {
                    "index": 0,
                    "inputPurl": p_clean,
                    "canonicalPurl": p_clean,
                    "status": "no_known_malware",
                    "reasonCodes": [],
                    "findings": []
                },
                {
                    "index": 1,
                    "inputPurl": p_bad,
                    "canonicalPurl": p_bad,
                    "status": "confirmed_malware",
                    "reasonCodes": ["known_malware"],
                    "findings": [{
                        "code": "malware",
                        "scope": "version",
                        "url": "https://socket.dev/npm/package/evil/alerts/1.0.0"
                    }]
                },
                {
                    "index": 2,
                    "inputPurl": p_unknown,
                    "canonicalPurl": null,
                    "status": "unknown",
                    "reasonCodes": ["not_indexed"],
                    "findings": []
                },
                {
                    "index": 3,
                    "inputPurl": p_err,
                    "canonicalPurl": null,
                    "status": "error",
                    "reasonCodes": [],
                    "findings": []
                },
                {
                    "index": 4,
                    "inputPurl": p_unsup,
                    "canonicalPurl": null,
                    "status": "unsupported",
                    "reasonCodes": ["unsupported_spec"],
                    "findings": []
                }
            ]
        })
        .to_string();

        let (verdicts, unsupported) = parse_malware_checks_response(&body, &requested).unwrap();
        assert!(!verdicts[p_clean].blocked);
        assert!(!verdicts[p_clean].warning);
        assert!(!verdicts[p_clean].cacheable);

        assert!(verdicts[p_bad].blocked);
        assert!(!verdicts[p_bad].cacheable);
        assert!(verdicts[p_bad].detail.contains("malware (version):"));

        assert!(verdicts[p_unknown].blocked);
        assert!(!verdicts[p_unknown].cacheable);
        assert!(verdicts[p_unknown].detail.contains("unknown: not_indexed"));

        assert!(verdicts[p_err].blocked);
        assert!(!verdicts[p_err].cacheable);
        assert!(verdicts[p_err].detail.contains("error"));

        assert!(!verdicts.contains_key(p_unsup));
        assert_eq!(unsupported, vec![p_unsup.to_owned()]);

        // Defensive: no_known_malware with non-empty findings still blocks.
        let contradictory = serde_json::json!({
            "context": { "reuse": "none" },
            "results": [{
                "index": 0,
                "inputPurl": p_clean,
                "status": "no_known_malware",
                "reasonCodes": [],
                "findings": [{"code": "malware", "scope": "package"}]
            }]
        })
        .to_string();
        let (v, _) = parse_malware_checks_response(&contradictory, &[p_clean.to_owned()]).unwrap();
        assert!(v[p_clean].blocked);
        assert_eq!(v[p_clean].detail, "malware (package)");

        // Exercise remaining format_malware_findings formatting and fallback branches.
        assert_eq!(
            format_malware_findings(
                &[
                    serde_json::json!({"code": "malware", "url": "https://socket.dev/alert"}),
                    serde_json::json!({"description": "credential exfiltration"}),
                    serde_json::json!({"code": "typosquat"}),
                    serde_json::json!({}),
                ],
                &[],
            ),
            "malware: https://socket.dev/alert; credential exfiltration; typosquat"
        );
        assert_eq!(
            format_malware_findings(&[], &[serde_json::json!("known_malware"), serde_json::json!("")]),
            "known_malware"
        );
        assert_eq!(format_malware_findings(&[], &[]), "confirmed malware");

        // Malformed responses fail closed.
        for bad_json in [
            "not json",
            r#"{"context":{"reuse":"cache"},"results":[]}"#,
            r#"{"context":{"reuse":"none"}}"#,
            r#"{"context":{"reuse":"none"},"results":[]}"#,
            r#"{"context":{"reuse":"none"},"results":[{"index":1,"inputPurl":"pkg:npm/lodash@4.17.21","status":"no_known_malware","reasonCodes":[],"findings":[]}]}"#,
            r#"{"context":{"reuse":"none"},"results":[{"index":0,"inputPurl":"pkg:npm/other@1.0.0","status":"no_known_malware","reasonCodes":[],"findings":[]}]}"#,
            r#"{"context":{"reuse":"none"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"no_known_malware","reasonCodes":[]}]}"#,
            r#"{"context":{"reuse":"none"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"no_known_malware","findings":[]}]}"#,
            r#"{"context":{"reuse":"none"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"weird","reasonCodes":[],"findings":[]}]}"#,
        ] {
            assert!(
                parse_malware_checks_response(bad_json, &[p_clean.to_owned()]).is_err(),
                "expected error for {bad_json}"
            );
        }
    }

    #[test]
    fn parses_v1_org_checks_responses_and_enforces_completeness_rules() {
        let p_allow = "pkg:npm/lodash@4.17.21";
        let p_monitor = "pkg:npm/express@5.0.0";
        let p_warn = "pkg:pypi/requests@2.32.0";
        let p_block_incomplete = "pkg:npm/evil@1.0.0";
        let p_pending = "pkg:pypi/new-pkg@1.0.0";
        let p_stale = "pkg:npm/stale@1.0.0";
        let p_partial_cov = "pkg:pypi/partial@1.0.0";
        let p_indet = "pkg:npm/indet@1.0.0";
        let requested = vec![
            p_allow.to_owned(),
            p_monitor.to_owned(),
            p_warn.to_owned(),
            p_block_incomplete.to_owned(),
            p_pending.to_owned(),
            p_stale.to_owned(),
            p_partial_cov.to_owned(),
            p_indet.to_owned(),
        ];

        let body = serde_json::json!({
            "context": {
                "mode": "organization",
                "organizationSlug": "example-team",
                "policyScope": "organization-default",
                "policyRevision": 12
            },
            "results": [
                {
                    "index": 0,
                    "inputPurl": p_allow,
                    "status": "complete",
                    "action": "allow",
                    "reasons": [],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 1,
                    "inputPurl": p_monitor,
                    "status": "complete",
                    "action": "monitor",
                    "reasons": [],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 2,
                    "inputPurl": p_warn,
                    "status": "complete",
                    "action": "warn",
                    "reasons": [{ "code": "deprecated", "message": "package is deprecated" }],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 3,
                    "inputPurl": p_block_incomplete,
                    "status": "pending",
                    "action": "block",
                    "reasons": [{ "code": "malware", "message": "known malware" }],
                    "coverage": { "complete": false, "reason": "analysis_incomplete" },
                    "freshness": { "state": "unknown" }
                },
                {
                    "index": 4,
                    "inputPurl": p_pending,
                    "status": "pending",
                    "action": "allow",
                    "reasons": [{ "code": "analysis_pending" }],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 5,
                    "inputPurl": p_stale,
                    "status": "complete",
                    "action": "allow",
                    "reasons": [],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "stale" }
                },
                {
                    "index": 6,
                    "inputPurl": p_partial_cov,
                    "status": "complete",
                    "action": "warn",
                    "reasons": [],
                    "coverage": { "complete": false, "reason": "analysis_incomplete" },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 7,
                    "inputPurl": p_indet,
                    "status": "pending",
                    "action": "indeterminate",
                    "reasons": [{ "code": "analysis_pending" }],
                    "coverage": { "complete": false, "reason": "analysis_incomplete" },
                    "freshness": { "state": "unknown" }
                }
            ]
        })
        .to_string();

        let verdicts = parse_org_checks_response(&body, &requested, "example-team").unwrap();
        assert_eq!(verdicts[p_allow].kind(), VerdictKind::Allow);
        assert!(!verdicts[p_allow].cacheable);

        assert_eq!(verdicts[p_monitor].kind(), VerdictKind::Allow);
        assert!(!verdicts[p_monitor].cacheable);

        assert_eq!(verdicts[p_warn].kind(), VerdictKind::Warn);
        assert!(!verdicts[p_warn].cacheable);
        assert_eq!(verdicts[p_warn].detail, "deprecated: package is deprecated");

        // Block remains blocking even when coverage/status/freshness are incomplete.
        assert_eq!(verdicts[p_block_incomplete].kind(), VerdictKind::Block);
        assert!(!verdicts[p_block_incomplete].cacheable);
        assert_eq!(
            verdicts[p_block_incomplete].detail,
            "malware: known malware"
        );

        // Incomplete allow/warn/monitor and indeterminate fail closed.
        assert_eq!(verdicts[p_pending].kind(), VerdictKind::Block);
        assert!(verdicts[p_pending].detail.contains("status=pending"));
        assert_eq!(verdicts[p_stale].kind(), VerdictKind::Block);
        assert!(verdicts[p_stale].detail.contains("freshness=stale"));
        assert_eq!(verdicts[p_partial_cov].kind(), VerdictKind::Block);
        assert!(
            verdicts[p_partial_cov]
                .detail
                .contains("coverage=analysis_incomplete")
        );
        assert_eq!(verdicts[p_indet].kind(), VerdictKind::Block);
        assert!(verdicts[p_indet].detail.contains("action=indeterminate"));

        // Block with empty reasons and blank coverage.reason exercises fallback branches.
        let empty_block_body = serde_json::json!({
            "context": {
                "mode": "organization",
                "organizationSlug": "example-team"
            },
            "results": [{
                "index": 0,
                "inputPurl": p_allow,
                "status": "complete",
                "action": "block",
                "reasons": [],
                "coverage": { "complete": true, "reason": "   " },
                "freshness": { "state": "current" }
            }]
        })
        .to_string();
        let empty_block =
            parse_org_checks_response(&empty_block_body, &[p_allow.to_owned()], "example-team")
                .unwrap();
        assert_eq!(empty_block[p_allow].kind(), VerdictKind::Block);
        assert_eq!(empty_block[p_allow].detail, "blocked by organization policy");

        // Mismatched org slug, wrong mode, wrong index/purl, missing fields, unknown action error out.
        assert!(parse_org_checks_response(&body, &requested, "other-team").is_err());
        for bad_json in [
            "not json",
            r#"{"context":{"mode":"public","organizationSlug":"example-team"},"results":[]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/other@1.0.0","status":"complete","action":"allow","reasons":[],"coverage":{"complete":true,"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","action":"allow","reasons":[],"coverage":{"complete":true,"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","reasons":[],"coverage":{"complete":true,"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"allow","coverage":{"complete":true,"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"allow","reasons":[],"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"allow","reasons":[],"coverage":{"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"allow","reasons":[],"coverage":{"complete":true,"reason":null}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"unknown_act","reasons":[],"coverage":{"complete":true,"reason":null},"freshness":{"state":"current"}}]}"#,
            r#"{"context":{"mode":"organization","organizationSlug":"example-team"},"results":[{"index":0,"inputPurl":"pkg:npm/lodash@4.17.21","status":"complete","action":"allow","reasons":[],"coverage":{"complete":true,"reason":123},"freshness":{"state":"current"}}]}"#,
        ] {
            assert!(
                parse_org_checks_response(bad_json, &[p_allow.to_owned()], "example-team").is_err(),
                "expected error for {bad_json}"
            );
        }
    }

    #[tokio::test]
    async fn malware_checks_handles_200_404_fallback_unsupported_and_500() {
        // 1. 200 OK with clean + malware + unsupported fallback to /batch
        let malware_calls = Arc::new(AtomicUsize::new(0));
        let malware_calls_srv = malware_calls.clone();
        let (malware_url, malware_srv) = spawn_http_mock(1, move |_, headers, body| {
            malware_calls_srv.fetch_add(1, Ordering::SeqCst);
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let pkgs = parsed["packages"].as_array().unwrap();
            assert_eq!(pkgs.len(), 3);
            let mut results = Vec::new();
            for (idx, p) in pkgs.iter().enumerate() {
                let purl = p["purl"].as_str().unwrap();
                let item = match purl {
                    "pkg:npm/evil@1.0.0" => serde_json::json!({
                        "index": idx,
                        "inputPurl": purl,
                        "status": "confirmed_malware",
                        "reasonCodes": ["known_malware"],
                        "findings": [{"code": "malware", "scope": "version", "url": "https://socket.dev/x"}]
                    }),
                    "pkg:npm/unsup@1.0.0" => serde_json::json!({
                        "index": idx,
                        "inputPurl": purl,
                        "status": "unsupported",
                        "reasonCodes": [],
                        "findings": []
                    }),
                    _ => serde_json::json!({
                        "index": idx,
                        "inputPurl": purl,
                        "status": "no_known_malware",
                        "reasonCodes": [],
                        "findings": []
                    }),
                };
                results.push(item);
            }
            let payload = serde_json::json!({
                "context": { "reuse": "none" },
                "results": results,
            })
            .to_string();
            http_response("200 OK", payload.as_bytes())
        })
        .await;

        let (batch_url, batch_srv) = spawn_http_mock(1, |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let components = parsed["components"].as_array().unwrap();
            assert_eq!(components.len(), 1);
            assert_eq!(components[0]["purl"], "pkg:npm/unsup@1.0.0");
            let resp = r#"{"_type":"artifact","inputPurl":"pkg:npm/unsup@1.0.0","type":"npm","alerts":[]}"#;
            http_response("200 OK", resp.as_bytes())
        })
        .await;

        let client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: format!("{batch_url}/batch"),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{malware_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();

        let (v_good, v_evil, v_unsup) = tokio::join!(
            client.check("pkg:npm/good@1.0.0"),
            client.check("pkg:npm/evil@1.0.0"),
            client.check("pkg:npm/unsup@1.0.0"),
        );
        assert!(!v_good.blocked);
        assert!(!v_good.cacheable);
        assert!(v_evil.blocked);
        assert!(!v_evil.cacheable);
        assert!(!v_unsup.blocked);
        assert!(v_unsup.cacheable);
        assert_eq!(malware_calls.load(Ordering::SeqCst), 1);
        malware_srv.await.unwrap();
        batch_srv.await.unwrap();

        // 2. HTTP 404 backs off malware/checks and transparently falls back to /batch
        let (gated_url, gated_srv) = spawn_http_mock(1, |_, _, _| {
            http_response("404 Not Found", br#"{"error":"Route not found"}"#)
        })
        .await;
        let (fb_batch_url, fb_batch_srv) = spawn_http_mock(2, |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let purl = parsed["components"][0]["purl"].as_str().unwrap();
            let resp =
                format!(r#"{{"_type":"artifact","inputPurl":"{purl}","type":"npm","alerts":[]}}"#);
            http_response("200 OK", resp.as_bytes())
        })
        .await;

        let gated_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: format!("{fb_batch_url}/batch"),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{gated_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();

        let v1 = gated_client.check("pkg:npm/one@1.0.0").await;
        assert!(!v1.blocked);
        // Second call goes straight to /batch during backoff (gated_srv only accepts 1 request)
        let v2 = gated_client.check("pkg:npm/two@1.0.0").await;
        assert!(!v2.blocked);
        gated_srv.await.unwrap();
        fb_batch_srv.await.unwrap();

        // 3. HTTP 500 on malware/checks fails closed (does not silently downgrade)
        let (err_url, err_srv) = spawn_http_mock(1, |_, _, _| {
            http_response("500 Internal Server Error", b"server error")
        })
        .await;
        let err_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{err_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let v_err = err_client.check("pkg:npm/fail@1.0.0").await;
        assert!(v_err.blocked);
        assert!(v_err.detail.contains("HTTP 500"));
        err_srv.await.unwrap();
    }

    #[tokio::test]
    async fn org_policy_checks_routes_npm_pypi_skips_filter_and_pins_bearer_auth() {
        let dir = temp_test_dir("org-tls");
        fs::create_dir_all(&dir).unwrap();

        let certified =
            rcgen::generate_simple_self_signed(vec!["api.socket.dev".to_owned()]).unwrap();
        let cert_pem_path = dir.join("api-socket-ca.pem");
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
            let (headers, body) = read_http_request(&mut tls).await;
            assert!(
                headers.starts_with("POST /v1/orgs/acme-team/packages/checks HTTP/1.1"),
                "unexpected request line: {headers}"
            );
            assert!(
                headers
                    .to_ascii_lowercase()
                    .contains("authorization: bearer org-secret-token")
            );
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let pkgs = parsed["packages"].as_array().unwrap();
            assert_eq!(pkgs.len(), 2);
            let results: Vec<Value> = pkgs
                .iter()
                .enumerate()
                .map(|(idx, p)| {
                    let purl = p["purl"].as_str().unwrap();
                    if purl.starts_with("pkg:pypi/") {
                        serde_json::json!({
                            "index": idx,
                            "inputPurl": purl,
                            "status": "complete",
                            "action": "block",
                            "reasons": [{ "code": "license_policy", "message": "disallowed license" }],
                            "coverage": { "complete": true, "reason": null },
                            "freshness": { "state": "current" }
                        })
                    } else {
                        serde_json::json!({
                            "index": idx,
                            "inputPurl": purl,
                            "status": "complete",
                            "action": "allow",
                            "reasons": [],
                            "coverage": { "complete": true, "reason": null },
                            "freshness": { "state": "current" }
                        })
                    }
                })
                .collect();
            let resp = serde_json::json!({
                "context": {
                    "mode": "organization",
                    "organizationSlug": "acme-team",
                    "policyScope": "organization-default",
                    "policyRevision": 7
                },
                "results": results
            })
            .to_string();
            tls.write_all(&http_response("200 OK", resp.as_bytes()))
                .await
                .unwrap();
            let _ = tls.shutdown().await;
        });

        let (batch_url, batch_srv) = spawn_http_mock(1, |_, headers, body| {
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(parsed["components"][0]["purl"], "pkg:cargo/serde@1.0.228");
            let resp = r#"{"_type":"artifact","inputPurl":"pkg:cargo/serde@1.0.228","type":"cargo","alerts":[]}"#;
            http_response("200 OK", resp.as_bytes())
        })
        .await;

        let client = PurlClient::with_endpoints_config(
            Some("org-secret-token".to_owned()),
            Some("acme-team".to_owned()),
            &|key| match key {
                "SSL_CERT_FILE" => Some(cert_pem_path.clone().into_os_string()),
                _ => None,
            },
            ApiEndpoints {
                batch_url: format!("{batch_url}/batch"),
                // Even if filter were reachable, org-policy mode must not short-circuit on it.
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some("http://127.0.0.1:1/malware".to_owned()),
                org_checks_base_url: format!("https://api.socket.dev:{}", addr.port()),
            },
            None,
            &[("api.socket.dev", addr)],
        )
        .unwrap();

        let (v_npm, v_pypi, v_cargo) = tokio::join!(
            client.check("pkg:npm/lodash@4.17.21"),
            client.check("pkg:pypi/requests@2.32.0"),
            client.check("pkg:cargo/serde@1.0.228"),
        );
        assert_eq!(v_npm.kind(), VerdictKind::Allow);
        assert!(!v_npm.cacheable);
        assert_eq!(v_pypi.kind(), VerdictKind::Block);
        assert!(!v_pypi.cacheable);
        assert!(v_pypi.detail.contains("disallowed license"));
        assert_eq!(v_cargo.kind(), VerdictKind::Allow);
        assert!(v_cargo.cacheable);
        // Org-policy mode must never consult or load the local malware-only WASM filter.
        assert!(matches!(
            *client.filter_state.lock().await,
            FilterState::Unloaded
        ));

        // Oversized PURL (> 2048 chars) fails closed immediately without network call.
        let huge = format!("pkg:npm/{}@1.0.0", "a".repeat(2100));
        let v_huge = client.check(&huge).await;
        assert!(v_huge.blocked);
        assert!(v_huge.detail.contains("2048"));

        tls_server.await.unwrap();
        batch_srv.await.unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn chunks_org_purls_by_count_and_byte_budget_and_matches_slug_case_insensitively() {
        let many: Vec<String> = (0..105)
            .map(|i| format!("pkg:npm/pkg-{i:03}@1.0.0"))
            .collect();
        let chunks = chunk_check_purls(&many, BATCH_MAX_SIZE, MAX_CHECK_REQUEST_BYTES);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].len(), 100);
        assert_eq!(chunks[1].len(), 5);

        // Byte-budget splitting accounts for JSON escaping expansion.
        let escaped_purls: Vec<String> = (0..10)
            .map(|i| format!("pkg:npm/{i}-\"{}\"@1.0.0", "\\".repeat(40)))
            .collect();
        let tight = chunk_check_purls(&escaped_purls, 100, 300);
        assert!(tight.len() > 1);
        for chunk in &tight {
            let payload = serde_json::json!({
                "packages": chunk.iter().map(|p| serde_json::json!({ "purl": p })).collect::<Vec<_>>()
            })
            .to_string();
            assert!(
                payload.len() <= 300,
                "chunk payload too big: {}",
                payload.len()
            );
        }

        // Case-insensitive organizationSlug match accepts canonical lowercase responses.
        let p = "pkg:npm/lodash@4.17.21";
        let body = serde_json::json!({
            "context": {
                "mode": "organization",
                "organizationSlug": "example-team"
            },
            "results": [{
                "index": 0,
                "inputPurl": p,
                "status": "complete",
                "action": "allow",
                "reasons": [],
                "coverage": { "complete": true, "reason": null },
                "freshness": { "state": "current" }
            }]
        })
        .to_string();
        let verdicts = parse_org_checks_response(&body, &[p.to_owned()], "Example-Team").unwrap();
        assert_eq!(verdicts[p].kind(), VerdictKind::Allow);
        assert!(parse_org_checks_response(&body, &[p.to_owned()], "other-team").is_err());

        // validate_env_org_slug_with rejects malformed slugs and accepts valid or absent slugs.
        assert!(PurlClient::validate_env_org_slug_with(&|_| None).is_ok());
        assert!(
            PurlClient::validate_env_org_slug_with(&|k| {
                (k == "SOCKET_ORG_SLUG").then(|| "acme-team".into())
            })
            .is_ok()
        );
        assert!(
            PurlClient::validate_env_org_slug_with(&|k| {
                (k == "SOCKET_CLI_ORG_SLUG").then(|| "../escape".into())
            })
            .is_err()
        );
    }

    #[tokio::test]
    async fn chunks_large_batches_handles_filter_possible_match_and_org_errors_fail_closed() {
        // 1. Loaded WASM filter returning PossibleMatch routes npm to /v1/packages/malware/checks.
        let possible_wasm =
            crate::malware_filter::build_minimal_test_wasm(1, now_unix_secs() + 3600, 3);
        let (filter_url, filter_srv) =
            spawn_http_mock(1, move |_, _, _| http_response("200 OK", &possible_wasm)).await;
        let (mc_url, mc_srv) = spawn_http_mock(1, |_, headers, body| {
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let purl = parsed["packages"][0]["purl"].as_str().unwrap();
            let resp = serde_json::json!({
                "context": { "reuse": "none" },
                "results": [{
                    "index": 0,
                    "inputPurl": purl,
                    "status": "confirmed_malware",
                    "reasonCodes": ["known_malware"],
                    "findings": [{ "code": "malware", "scope": "version", "url": "https://socket.dev/x" }]
                }]
            })
            .to_string();
            http_response("200 OK", resp.as_bytes())
        })
        .await;
        let filter_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: format!("{filter_url}/filter"),
                malware_checks_url: Some(format!("{mc_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let v_possible = filter_client.check("pkg:npm/evil@1.0.0").await;
        assert!(v_possible.blocked);
        assert!(!v_possible.cacheable);
        filter_srv.await.unwrap();
        mc_srv.await.unwrap();

        // 2. >100 PURLs in MalwareChecks: 404 on chunk 1 backs off immediately (1 malware request)
        // and forwards all 105 PURLs to /batch in 2 chunks (100 + 5).
        let (mc_404_url, mc_404_srv) = spawn_http_mock(1, |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(parsed["packages"].as_array().unwrap().len(), 100);
            http_response("404 Not Found", br#"{"error":"Route not found"}"#)
        })
        .await;
        let (fb_url, fb_srv) = spawn_http_mock(2, |idx, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let components = parsed["components"].as_array().unwrap();
            assert_eq!(components.len(), if idx == 0 { 100 } else { 5 });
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
        let large_mc_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: format!("{fb_url}/batch"),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{mc_404_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let purls_105: Vec<String> = (0..105)
            .map(|i| format!("pkg:npm/bulk-{i:03}@1.0.0"))
            .collect();
        let verdicts_105 = large_mc_client.dispatch_batch(&purls_105).await;
        assert_eq!(verdicts_105.len(), 105);
        assert!(verdicts_105.values().all(|v| !v.blocked));
        mc_404_srv.await.unwrap();
        fb_srv.await.unwrap();

        // 3. OrgPolicy: >100 PURLs chunked (100 + 5), non-Socket base URL never gets Bearer auth,
        // HTTP 401 and 404 fail closed (no fallback to /batch), and cached entries are bypassed.
        let (org_url, org_srv) = spawn_http_mock(4, |idx, headers, body| {
            // Plaintext non-Socket origin must NEVER receive Bearer credentials.
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            match idx {
                0 | 1 => {
                    let parsed: Value = serde_json::from_slice(&body).unwrap();
                    let pkgs = parsed["packages"].as_array().unwrap();
                    assert_eq!(pkgs.len(), if idx == 0 { 100 } else { 5 });
                    let results: Vec<Value> = pkgs
                        .iter()
                        .enumerate()
                        .map(|(i, p)| {
                            serde_json::json!({
                                "index": i,
                                "inputPurl": p["purl"].as_str().unwrap(),
                                "status": "complete",
                                "action": "allow",
                                "reasons": [],
                                "coverage": { "complete": true, "reason": null },
                                "freshness": { "state": "current" }
                            })
                        })
                        .collect();
                    let resp = serde_json::json!({
                        "context": { "mode": "organization", "organizationSlug": "acme-team" },
                        "results": results
                    })
                    .to_string();
                    http_response("200 OK", resp.as_bytes())
                }
                2 => http_response("401 Unauthorized", br#"{"statusCode":401}"#),
                _ => http_response("404 Not Found", br#"{"statusCode":404}"#),
            }
        })
        .await;
        let org_client = PurlClient::with_endpoints_config(
            Some("secret-token".to_owned()),
            Some("Acme-Team".to_owned()),
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: None,
                org_checks_base_url: org_url,
            },
            None,
            &[],
        )
        .unwrap();
        let org_verdicts = org_client.dispatch_batch(&purls_105).await;
        assert_eq!(org_verdicts.len(), 105);
        assert!(org_verdicts.values().all(|v| !v.blocked && !v.cacheable));

        // Seed cache with an allow entry for npm: org-policy mode must bypass cache and hit API (401).
        org_client.cache.lock().unwrap().insert(
            "pkg:npm/cached@1.0.0".to_owned(),
            CachedVerdict {
                expires_at_secs: now_unix_secs() + 600,
                verdict: Verdict::allow("stale-cached"),
            },
        );
        let v_401 = org_client.check("pkg:npm/cached@1.0.0").await;
        assert!(v_401.blocked);
        assert!(v_401.detail.contains("HTTP 401"));

        let v_404 = org_client.check("pkg:pypi/requests@2.32.0").await;
        assert!(v_404.blocked);
        assert!(v_404.detail.contains("HTTP 404"));
        org_srv.await.unwrap();
    }

    #[test]
    fn format_org_reasons_preserves_alert_type_alongside_code() {
        let p_block = "pkg:npm/evil@1.0.0";
        let p_warn = "pkg:pypi/fresh@0.1.0";
        let body = serde_json::json!({
            "context": {
                "mode": "organization",
                "organizationSlug": "example-team"
            },
            "results": [
                {
                    "index": 0,
                    "inputPurl": p_block,
                    "status": "complete",
                    "action": "block",
                    "reasons": [{ "code": "policy_block", "alertType": "malware" }],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                },
                {
                    "index": 1,
                    "inputPurl": p_warn,
                    "status": "complete",
                    "action": "warn",
                    "reasons": [{
                        "code": "policy_warn",
                        "alertType": "recentlyPublished",
                        "message": "published less than 24h ago"
                    }],
                    "coverage": { "complete": true, "reason": null },
                    "freshness": { "state": "current" }
                }
            ]
        })
        .to_string();

        let verdicts = parse_org_checks_response(
            &body,
            &[p_block.to_owned(), p_warn.to_owned()],
            "example-team",
        )
        .unwrap();
        assert_eq!(verdicts[p_block].kind(), VerdictKind::Block);
        assert_eq!(verdicts[p_block].detail, "policy_block (malware)");
        assert_eq!(verdicts[p_warn].kind(), VerdictKind::Warn);
        assert_eq!(
            verdicts[p_warn].detail,
            "policy_warn (recentlyPublished): published less than 24h ago"
        );

        // Edge cases: identical code & alertType deduplicate, null/blank fields fall back cleanly,
        // plain string reasons and multiple entries are preserved.
        let formatted = format_org_reasons(&[
            serde_json::json!({ "code": "malware", "alertType": "malware" }),
            serde_json::json!({ "code": null, "alertType": "typoSquat" }),
            serde_json::json!({ "code": "  ", "type": "license_policy", "message": null, "description": "GPL-3.0" }),
            serde_json::json!({ "code": "policy_block", "alertType": "   ", "detail": "blocked" }),
            serde_json::json!("raw reason"),
            serde_json::json!({}),
        ]);
        assert_eq!(
            formatted,
            "malware; typoSquat; license_policy: GPL-3.0; policy_block: blocked; raw reason"
        );
    }

    #[tokio::test]
    async fn malware_checks_validates_purl_length_without_failing_valid_batch_items() {
        // Direct helper check for empty and boundary lengths (2048 valid, 2049 invalid).
        let prefix = "pkg:npm/";
        let suffix = "@1.0.0";
        let max_valid_purl = format!(
            "{prefix}{}{suffix}",
            "a".repeat(MAX_CHECK_PURL_BYTES - prefix.len() - suffix.len())
        );
        assert_eq!(max_valid_purl.len(), MAX_CHECK_PURL_BYTES);
        let too_long_purl = format!("{max_valid_purl}x");
        assert_eq!(too_long_purl.len(), MAX_CHECK_PURL_BYTES + 1);

        let mut helper_verdicts = HashMap::new();
        let kept = partition_valid_check_purls(
            vec![String::new(), max_valid_purl.clone(), too_long_purl.clone()],
            "Malware checks API error",
            &mut helper_verdicts,
        );
        assert_eq!(kept, vec![max_valid_purl.clone()]);
        assert!(helper_verdicts[""].blocked);
        assert!(!helper_verdicts[""].cacheable);
        assert!(helper_verdicts[""].detail.contains("1..=2048"));
        assert!(helper_verdicts[&too_long_purl].blocked);
        assert!(!helper_verdicts[&too_long_purl].cacheable);
        assert!(helper_verdicts[&too_long_purl].detail.contains("1..=2048"));

        // Mixed batch: only the valid PURLs (normal + exact 2048-byte boundary) are sent to
        // /v1/packages/malware/checks; the 2049-byte PURL fails closed locally without triggering
        // HTTP 400 for the rest of the batch.
        let normal_purl = "pkg:npm/lodash@4.17.21".to_owned();
        let expected_valid = vec![max_valid_purl.clone(), normal_purl.clone()];
        let expected_valid_srv = expected_valid.clone();
        let (mc_url, mc_srv) = spawn_http_mock(1, move |_, headers, body| {
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let pkgs = parsed["packages"].as_array().unwrap();
            let sent: Vec<String> = pkgs
                .iter()
                .map(|p| p["purl"].as_str().unwrap().to_owned())
                .collect();
            assert_eq!(sent, expected_valid_srv);
            let results: Vec<Value> = sent
                .iter()
                .enumerate()
                .map(|(idx, purl)| {
                    serde_json::json!({
                        "index": idx,
                        "inputPurl": purl,
                        "status": "no_known_malware",
                        "reasonCodes": [],
                        "findings": []
                    })
                })
                .collect();
            let resp = serde_json::json!({
                "context": { "reuse": "none" },
                "results": results
            })
            .to_string();
            http_response("200 OK", resp.as_bytes())
        })
        .await;

        let client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{mc_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();

        let mixed_verdicts = client
            .dispatch_batch(&[
                max_valid_purl.clone(),
                too_long_purl.clone(),
                normal_purl.clone(),
            ])
            .await;
        assert_eq!(mixed_verdicts.len(), 3);
        assert!(!mixed_verdicts[&normal_purl].blocked);
        assert!(!mixed_verdicts[&max_valid_purl].blocked);
        assert!(mixed_verdicts[&too_long_purl].blocked);
        assert!(!mixed_verdicts[&too_long_purl].cacheable);
        assert_eq!(
            mixed_verdicts[&too_long_purl].detail,
            "Malware checks API error: PURL length must be 1..=2048 characters"
        );
        mc_srv.await.unwrap();

        // Batch containing only an oversized PURL makes zero network calls (would fail against :1).
        let offline_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(
                    "http://127.0.0.1:1/v1/packages/malware/checks".to_owned(),
                ),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let v_only_huge = offline_client.check(&too_long_purl).await;
        assert!(v_only_huge.blocked);
        assert!(!v_only_huge.cacheable);
        assert_eq!(
            v_only_huge.detail,
            "Malware checks API error: PURL length must be 1..=2048 characters"
        );

        // Loaded local WASM filter (NoFilterMatch) must not short-circuit an oversized
        // (> 2048-byte) npm PURL as clean, even though the filter accepts up to 4096 bytes.
        let clean_wasm =
            crate::malware_filter::build_minimal_test_wasm(1, now_unix_secs() + 3600, 2);
        let (filter_url, filter_srv) =
            spawn_http_mock(1, move |_, _, _| http_response("200 OK", &clean_wasm)).await;
        let filtered_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: "http://127.0.0.1:1/batch".to_owned(),
                filter_url: format!("{filter_url}/filter"),
                malware_checks_url: Some(
                    "http://127.0.0.1:1/v1/packages/malware/checks".to_owned(),
                ),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let v_filtered_clean = filtered_client.check(&normal_purl).await;
        assert!(!v_filtered_clean.blocked);
        assert_eq!(v_filtered_clean.detail, "no known malware (filter)");
        let v_filtered_huge = filtered_client.check(&too_long_purl).await;
        assert!(v_filtered_huge.blocked);
        assert!(!v_filtered_huge.cacheable);
        assert_eq!(
            v_filtered_huge.detail,
            "Malware checks API error: PURL length must be 1..=2048 characters"
        );
        filter_srv.await.unwrap();

        // Mixed batch when /v1/packages/malware/checks returns HTTP 404: the oversized PURL
        // stays blocked locally while the valid PURL falls back cleanly to /batch.
        let (mc_404_url, mc_404_srv) = spawn_http_mock(1, move |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let pkgs = parsed["packages"].as_array().unwrap();
            assert_eq!(pkgs.len(), 1);
            assert_eq!(pkgs[0]["purl"], "pkg:npm/lodash@4.17.21");
            http_response("404 Not Found", br#"{"error":"Route not found"}"#)
        })
        .await;
        let (fb_batch_url, fb_batch_srv) = spawn_http_mock(1, |_, _, body| {
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            let components = parsed["components"].as_array().unwrap();
            assert_eq!(components.len(), 1);
            assert_eq!(components[0]["purl"], "pkg:npm/lodash@4.17.21");
            let resp =
                r#"{"_type":"artifact","inputPurl":"pkg:npm/lodash@4.17.21","type":"npm","alerts":[]}"#;
            http_response("200 OK", resp.as_bytes())
        })
        .await;
        let fallback_client = PurlClient::with_endpoints_config(
            None,
            None,
            &|_| None,
            ApiEndpoints {
                batch_url: format!("{fb_batch_url}/batch"),
                filter_url: "http://127.0.0.1:1/filter".to_owned(),
                malware_checks_url: Some(format!("{mc_404_url}/v1/packages/malware/checks")),
                org_checks_base_url: ORG_CHECKS_BASE_URL.to_owned(),
            },
            None,
            &[],
        )
        .unwrap();
        let fallback_verdicts = fallback_client
            .dispatch_batch(&[too_long_purl.clone(), normal_purl.clone()])
            .await;
        assert_eq!(fallback_verdicts.len(), 2);
        assert!(!fallback_verdicts[&normal_purl].blocked);
        assert!(fallback_verdicts[&normal_purl].cacheable);
        assert!(fallback_verdicts[&too_long_purl].blocked);
        assert!(!fallback_verdicts[&too_long_purl].cacheable);
        assert_eq!(
            fallback_verdicts[&too_long_purl].detail,
            "Malware checks API error: PURL length must be 1..=2048 characters"
        );
        mc_404_srv.await.unwrap();
        fb_batch_srv.await.unwrap();

        // format_malware_findings falls back to message when description is null or blank.
        assert_eq!(
            format_malware_findings(
                &[
                    serde_json::json!({ "description": null, "message": "credential stealer" }),
                    serde_json::json!({ "description": "   ", "message": "exfiltrates env" }),
                ],
                &[],
            ),
            "credential stealer; exfiltrates env"
        );
    }
}
