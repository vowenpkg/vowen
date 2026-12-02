use std::{
    env,
    error::Error,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::SystemTime,
};

use base64::Engine;
use hudsucker::rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair, KeyUsagePurpose};
use sha2::Digest;
use time::{Duration, OffsetDateTime};
use tokio::net::TcpListener;

use vowen_purl_guard::{
    api::PurlClient, malware_filter::write_file_atomic, proxy, upstream_proxy::UpstreamProxy,
};

const ACTIVE_ENV: &str = "VOWEN_PURL_GUARD_ACTIVE";
const DAEMON_STATE_FILENAME: &str = "daemon.state";
const DAEMON_IDLE_TIMEOUT_SECS: u64 = 15 * 60;
const TRUST_BUNDLE_MAX_AGE_SECS: u64 = 24 * 60 * 60;
const CUSTOM_CA_ENV_KEYS: &[&str] = &[
    "SSL_CERT_FILE",
    "CURL_CA_BUNDLE",
    "REQUESTS_CA_BUNDLE",
    "PIP_CERT",
    "CARGO_HTTP_CAINFO",
    "GIT_SSL_CAINFO",
    "npm_config_cafile",
    "YARN_HTTPS_CA_FILE_PATH",
];

fn data_dir() -> PathBuf {
    env::var_os("VOWEN_PURL_GUARD_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".vowen/purl-guard")))
        .unwrap_or_else(|| PathBuf::from(".vowen/purl-guard"))
}

fn set_private_permissions(path: &Path, directory: bool) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            path,
            fs::Permissions::from_mode(if directory { 0o700 } else { 0o600 }),
        )
    }
    #[cfg(not(unix))]
    {
        let _ = directory;
        let _ = path;
        Ok(())
    }
}

fn ensure_ca(directory: &Path) -> Result<(String, String), Box<dyn Error + Send + Sync>> {
    let cert_path = directory.join("ca.crt");
    let key_path = directory.join("ca.key");
    if let (Ok(cert), Ok(key)) = (
        fs::read_to_string(&cert_path),
        fs::read_to_string(&key_path),
    ) {
        return Ok((cert, key));
    }
    fs::create_dir_all(directory)?;
    set_private_permissions(directory, true)?;
    let key_pair = KeyPair::generate()?;
    let mut params = CertificateParams::default();
    let now = OffsetDateTime::now_utc();
    params.not_before = now - Duration::days(1);
    params.not_after = now + Duration::days(3_650);
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.key_usages = vec![
        KeyUsagePurpose::DigitalSignature,
        KeyUsagePurpose::KeyCertSign,
        KeyUsagePurpose::CrlSign,
    ];
    params.distinguished_name.push(
        hudsucker::rcgen::DnType::CommonName,
        "Vowen Guard Local CA",
    );
    let certificate = params.self_signed(&key_pair)?;
    fs::write(&cert_path, certificate.pem())?;
    fs::write(&key_path, key_pair.serialize_pem())?;
    set_private_permissions(&cert_path, false)?;
    set_private_permissions(&key_path, false)?;
    Ok((certificate.pem(), key_pair.serialize_pem()))
}

fn push_pem(out: &mut String, label: &str, der: &[u8]) {
    let encoded = base64::engine::general_purpose::STANDARD.encode(der);
    out.push_str("-----BEGIN ");
    out.push_str(label);
    out.push_str("-----\n");
    for line in encoded.as_bytes().chunks(64) {
        if let Ok(chunk) = std::str::from_utf8(line) {
            out.push_str(chunk);
            out.push('\n');
        }
    }
    out.push_str("-----END ");
    out.push_str(label);
    out.push_str("-----\n");
}

#[cfg(test)]
fn pem(label: &str, der: &[u8]) -> String {
    let mut out = String::new();
    push_pem(&mut out, label, der);
    out
}

fn is_fresh_cached_bundle(cached: &Path, ca_path: &Path) -> bool {
    let (Ok(cached_meta), Ok(ca_meta)) = (fs::metadata(cached), fs::metadata(ca_path)) else {
        return false;
    };
    if !cached_meta.is_file() || cached_meta.len() == 0 {
        return false;
    }
    let (Ok(cached_mtime), Ok(ca_mtime)) = (cached_meta.modified(), ca_meta.modified()) else {
        return false;
    };
    if cached_mtime < ca_mtime {
        return false;
    }
    SystemTime::now()
        .duration_since(cached_mtime)
        .is_ok_and(|age| age.as_secs() < TRUST_BUNDLE_MAX_AGE_SECS)
}

fn trust_bundle(
    directory: &Path,
    ca_path: &Path,
    ca_cert: &str,
) -> Result<PathBuf, Box<dyn Error + Send + Sync>> {
    let has_custom_ca = CUSTOM_CA_ENV_KEYS
        .iter()
        .any(|key| env::var_os(key).is_some());
    let cached_path = directory.join("client-ca-cached.pem");
    if !has_custom_ca && is_fresh_cached_bundle(&cached_path, ca_path) {
        return Ok(cached_path);
    }
    let roots = rustls_native_certs::load_native_certs();
    let mut bundle = String::with_capacity(roots.certs.len() * 1400 + ca_cert.len());
    for certificate in roots.certs {
        push_pem(&mut bundle, "CERTIFICATE", certificate.as_ref());
    }
    for key in CUSTOM_CA_ENV_KEYS {
        if let Some(path) = env::var_os(key) {
            let path = PathBuf::from(path);
            if !path.is_file() {
                return Err(format!("{key} does not point to a readable CA file").into());
            }
            bundle.push_str(&fs::read_to_string(path)?);
            bundle.push('\n');
        }
    }
    bundle.push_str(ca_cert);
    if !has_custom_ca {
        write_file_atomic(&cached_path, bundle.as_bytes())?;
        set_private_permissions(&cached_path, false)?;
        return Ok(cached_path);
    }
    let digest = format!("{:x}", sha2::Sha256::digest(bundle.as_bytes()));
    let output = directory.join(format!("client-ca-{digest}.pem"));
    if !output.exists() {
        write_file_atomic(&output, bundle.as_bytes())?;
        set_private_permissions(&output, false)?;
    }
    Ok(output)
}

fn apply_child_env(cmd: &mut Command, proxy_url: &str, ca_path: &str, bundle_path: &str) {
    cmd.env_remove("SOCKET_API_TOKEN")
        .env_remove("SOCKET_API_KEY");
    for key in [
        "ALL_PROXY",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "all_proxy",
        "http_proxy",
        "https_proxy",
        "npm_config_proxy",
        "npm_config_https_proxy",
        "YARN_HTTP_PROXY",
        "YARN_HTTPS_PROXY",
        "CARGO_HTTP_PROXY",
    ] {
        cmd.env(key, proxy_url);
    }
    for key in ["NO_PROXY", "no_proxy"] {
        cmd.env(key, "localhost,127.0.0.1,::1");
    }
    for key in CUSTOM_CA_ENV_KEYS {
        cmd.env(key, bundle_path);
    }
    cmd.env(ACTIVE_ENV, "1")
        .env("NODE_EXTRA_CA_CERTS", ca_path)
        .env("MISE_EXTRA_CA_CERTS", ca_path)
        .env("VPG_CA_CERT_PATH", ca_path)
        .env("NODE_USE_ENV_PROXY", "1")
        .env("npm_config_strict_ssl", "true")
        .env("YARN_ENABLE_STRICT_SSL", "true")
        .env("NODE_TLS_REJECT_UNAUTHORIZED", "1");
    let mut options = env::var("NODE_OPTIONS").unwrap_or_default();
    if !options
        .split_whitespace()
        .any(|option| option == "--use-openssl-ca")
    {
        if !options.is_empty() {
            options.push(' ');
        }
        options.push_str("--use-openssl-ca");
    }
    cmd.env("NODE_OPTIONS", options);
}

fn child_environment(proxy_url: &str, ca_path: &str, bundle_path: &str) -> Vec<(String, String)> {
    let mut values: std::collections::BTreeMap<String, String> = env::vars().collect();
    values.remove("SOCKET_API_TOKEN");
    values.remove("SOCKET_API_KEY");
    for key in [
        "ALL_PROXY",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "all_proxy",
        "http_proxy",
        "https_proxy",
        "npm_config_proxy",
        "npm_config_https_proxy",
        "YARN_HTTP_PROXY",
        "YARN_HTTPS_PROXY",
        "CARGO_HTTP_PROXY",
    ] {
        values.insert(key.into(), proxy_url.into());
    }
    for key in ["NO_PROXY", "no_proxy"] {
        values.insert(key.into(), "localhost,127.0.0.1,::1".into());
    }
    for key in [
        "SSL_CERT_FILE",
        "CURL_CA_BUNDLE",
        "REQUESTS_CA_BUNDLE",
        "PIP_CERT",
        "CARGO_HTTP_CAINFO",
        "GIT_SSL_CAINFO",
        "npm_config_cafile",
        "YARN_HTTPS_CA_FILE_PATH",
    ] {
        values.insert(key.into(), bundle_path.into());
    }
    values.insert(ACTIVE_ENV.into(), "1".into());
    values.insert("NODE_EXTRA_CA_CERTS".into(), ca_path.into());
    values.insert("MISE_EXTRA_CA_CERTS".into(), ca_path.into());
    values.insert("VPG_CA_CERT_PATH".into(), ca_path.into());
    values.insert("NODE_USE_ENV_PROXY".into(), "1".into());
    values.insert("npm_config_strict_ssl".into(), "true".into());
    values.insert("YARN_ENABLE_STRICT_SSL".into(), "true".into());
    values.insert("NODE_TLS_REJECT_UNAUTHORIZED".into(), "1".into());
    let mut options = values.get("NODE_OPTIONS").cloned().unwrap_or_default();
    if !options
        .split_whitespace()
        .any(|option| option == "--use-openssl-ca")
    {
        if !options.is_empty() {
            options.push(' ');
        }
        options.push_str("--use-openssl-ca");
    }
    values.insert("NODE_OPTIONS".into(), options);
    values.into_iter().collect()
}

fn java_home() -> Option<PathBuf> {
    if let Some(home) = env::var_os("JAVA_HOME") {
        return Some(PathBuf::from(home));
    }
    let output = Command::new("java")
        .args(["-XshowSettings:properties", "-version"])
        .output()
        .ok()?;
    let settings = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    settings.lines().find_map(|line| {
        let (key, value) = line.trim().split_once('=')?;
        (key.trim() == "java.home").then(|| PathBuf::from(value.trim()))
    })
}

fn create_java_truststore(
    directory: &Path,
    ca_path: &Path,
    ca_cert: &str,
) -> Result<PathBuf, Box<dyn Error + Send + Sync>> {
    let home = java_home().ok_or(
        "Maven and Gradle need JAVA_HOME or an available Java runtime for proxy certificate trust",
    )?;
    let executable = if cfg!(windows) { "java.exe" } else { "java" };
    let keytool_name = if cfg!(windows) {
        "keytool.exe"
    } else {
        "keytool"
    };
    let java = home.join("bin").join(executable);
    let keytool = home.join("bin").join(keytool_name);
    let cacerts = [
        home.join("lib/security/cacerts"),
        home.join("jre/lib/security/cacerts"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file())
    .ok_or("Java trust store is missing under JAVA_HOME")?;
    if !java.is_file() || !keytool.is_file() {
        return Err("JAVA_HOME is missing java or keytool".into());
    }
    let mut digest = sha2::Sha256::new();
    digest.update(home.as_os_str().to_string_lossy().as_bytes());
    digest.update(fs::read(&cacerts)?);
    digest.update(ca_cert.as_bytes());
    let digest = format!("{:x}", digest.finalize());
    let output = directory.join(format!("java-truststore-{digest}.cacerts"));
    if output.is_file() {
        return Ok(output);
    }
    let staging = directory.join(format!(
        ".java-truststore-{}-{digest}.tmp",
        std::process::id()
    ));
    fs::copy(&cacerts, &staging)?;
    set_private_permissions(&staging, false)?;
    let imported = Command::new(keytool)
        .args([
            "-importcert",
            "-noprompt",
            "-storepass",
            "changeit",
            "-alias",
        ])
        .arg(format!("vpg-{digest}"))
        .args(["-file"])
        .arg(ca_path)
        .args(["-keystore"])
        .arg(&staging)
        .output()?;
    if !imported.status.success() {
        let _ = fs::remove_file(&staging);
        return Err(format!(
            "Could not add the Vowen Guard CA to the Java trust store: {}",
            String::from_utf8_lossy(&imported.stderr).trim()
        )
        .into());
    }
    match fs::rename(&staging, &output) {
        Ok(()) => {}
        Err(_) if output.is_file() => {
            let _ = fs::remove_file(staging);
        }
        Err(error) => return Err(error.into()),
    }
    set_private_permissions(&output, false)?;
    Ok(output)
}

fn add_java_proxy_options(values: &mut Vec<(String, String)>, proxy_url: &str, truststore: &Path) {
    let host = "127.0.0.1";
    let port = proxy_url.rsplit(':').next().unwrap_or_default();
    let args = format!(
        "-Dhttp.proxyHost={host} -Dhttp.proxyPort={port} -Dhttps.proxyHost={host} -Dhttps.proxyPort={port} -Dhttp.nonProxyHosts=\"localhost|127.0.0.1|[::1]\" -Djavax.net.ssl.trustStore=\"{}\" -Djavax.net.ssl.trustStorePassword=changeit",
        truststore.to_string_lossy().replace('"', "\\\"")
    );
    let existing = values
        .iter()
        .find(|(key, _)| key == "JAVA_TOOL_OPTIONS")
        .map(|(_, value)| value.clone())
        .unwrap_or_default();
    values.retain(|(key, _)| key != "JAVA_TOOL_OPTIONS");
    values.push((
        "JAVA_TOOL_OPTIONS".into(),
        [existing.as_str(), &args]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
    ));
}

fn is_same_executable(candidate: &str, self_exe: Option<&Path>) -> bool {
    let Some(self_path) = self_exe else {
        return false;
    };
    let candidate_path = Path::new(candidate);
    if let Ok(resolved) = fs::canonicalize(candidate_path)
        && resolved == self_path
    {
        return true;
    }
    if candidate_path.components().count() == 1
        && let Some(paths) = env::var_os("PATH")
    {
        for dir in env::split_paths(&paths) {
            let full = dir.join(candidate);
            if let Ok(resolved) = fs::canonicalize(&full)
                && resolved == self_path
            {
                return true;
            }
        }
    }
    false
}

fn unwrap_target_command<'a>(
    args: &'a [String],
    self_exe: Option<&Path>,
) -> Result<(&'a str, &'a [String]), String> {
    let mut slice = args;
    for _ in 0..8 {
        let separator = slice
            .iter()
            .position(|arg| arg == "--")
            .ok_or_else(|| "Usage: vowen-purl-guard -- <command> [arguments]".to_owned())?;
        let command = slice
            .get(separator + 1)
            .ok_or_else(|| "Usage: vowen-purl-guard -- <command> [arguments]".to_owned())?;
        let rest = &slice[separator + 2..];
        if is_same_executable(command, self_exe) {
            if rest.iter().any(|arg| arg == "--") {
                slice = rest;
                continue;
            }
            return Err(format!(
                "Vowen Guard refused circular self-invocation of {command}"
            ));
        }
        return Ok((command.as_str(), rest));
    }
    Err("Vowen Guard refused excessive nested self-invocation".to_owned())
}

async fn wait_for_termination_signal() -> i32 {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut sigint = signal(SignalKind::interrupt()).ok();
        let mut sigterm = signal(SignalKind::terminate()).ok();
        let mut sighup = signal(SignalKind::hangup()).ok();
        tokio::select! {
            _ = async {
                if let Some(ref mut s) = sigint { s.recv().await } else { std::future::pending().await }
            } => 130,
            _ = async {
                if let Some(ref mut s) = sigterm { s.recv().await } else { std::future::pending().await }
            } => 143,
            _ = async {
                if let Some(ref mut s) = sighup { s.recv().await } else { std::future::pending().await }
            } => 129,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
        130
    }
}

async fn run_child(
    command: &str,
    command_args: &[String],
    environment: Option<Vec<(String, String)>>,
) -> Result<i32, Box<dyn Error + Send + Sync>> {
    let mut cmd = tokio::process::Command::new(command);
    cmd.args(command_args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    if let Some(env_vars) = environment {
        cmd.env_clear().envs(env_vars);
    }
    let mut child = cmd.spawn()?;
    tokio::select! {
        status = child.wait() => {
            let status = status?;
            Ok(status.code().unwrap_or(1))
        }
        exit_code = wait_for_termination_signal() => {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                child.wait(),
            ).await;
            Ok(exit_code)
        }
    }
}

fn exec_passthrough(
    command: &str,
    command_args: &[String],
) -> Result<i32, Box<dyn Error + Send + Sync>> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let err = Command::new(command).args(command_args).exec();
        Err(err.into())
    }
    #[cfg(not(unix))]
    {
        let status = Command::new(command)
            .args(command_args)
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .status()?;
        Ok(status.code().unwrap_or(1))
    }
}

fn is_java_build_tool(command: &str) -> bool {
    let executable = PathBuf::from(command)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(command)
        .to_ascii_lowercase();
    matches!(executable.as_str(), "mvn" | "gradle")
}

#[cfg(unix)]
fn raise_nofile_limit() {
    let _ = rlimit::increase_nofile_limit(10_240);
}

#[cfg(not(unix))]
fn raise_nofile_limit() {}

async fn run_proxy_session(
    command: &str,
    command_args: &[String],
) -> Result<i32, Box<dyn Error + Send + Sync>> {
    raise_nofile_limit();
    PurlClient::validate_env_org_slug()?;
    let directory = data_dir();
    let upstream_proxy = UpstreamProxy::from_environment()?;
    let (cert, key) = ensure_ca(&directory)?;
    let cert_path = directory.join("ca.crt");
    let bundle_path = trust_bundle(&directory, &cert_path, &cert)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    let proxy_url = format!("http://{address}");
    let mut environment = child_environment(
        &proxy_url,
        &cert_path.to_string_lossy(),
        &bundle_path.to_string_lossy(),
    );
    if is_java_build_tool(command) {
        let truststore = create_java_truststore(&directory, &cert_path, &cert)?;
        add_java_proxy_options(&mut environment, &proxy_url, &truststore);
    }
    // Defer PurlClient + TLS initialization into the background server task so
    // the child process spawns immediately after the listening socket is bound.
    let server_cert = cert.clone();
    let server_key = key.clone();
    let server = tokio::spawn(async move {
        let client = Arc::new(PurlClient::new()?);
        proxy::start(listener, &server_cert, &server_key, client, upstream_proxy).await
    });
    let code = run_child(command, command_args, Some(environment)).await?;
    server.abort();
    let _ = server.await;
    Ok(code)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DaemonState {
    pid: u32,
    proxy_url: String,
    ca_path: String,
    bundle_path: String,
}

impl DaemonState {
    fn serialize(&self) -> String {
        format!(
            "PID={}\nURL={}\nCA={}\nBUNDLE={}\n",
            self.pid, self.proxy_url, self.ca_path, self.bundle_path
        )
    }

    fn parse(text: &str) -> Option<Self> {
        let mut pid = None;
        let mut proxy_url = None;
        let mut ca_path = None;
        let mut bundle_path = None;
        for line in text.lines() {
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            match k {
                "PID" => pid = v.parse::<u32>().ok(),
                "URL" => proxy_url = Some(v.to_owned()),
                "CA" => ca_path = Some(v.to_owned()),
                "BUNDLE" => bundle_path = Some(v.to_owned()),
                _ => {}
            }
        }
        Some(Self {
            pid: pid?,
            proxy_url: proxy_url?,
            ca_path: ca_path?,
            bundle_path: bundle_path?,
        })
    }
}

fn read_live_daemon(directory: &Path) -> Option<DaemonState> {
    let text = fs::read_to_string(directory.join(DAEMON_STATE_FILENAME)).ok()?;
    let state = DaemonState::parse(&text)?;
    let addr = state.proxy_url.strip_prefix("http://")?;
    let parsed: std::net::SocketAddr = addr.parse().ok()?;
    if !parsed.ip().is_loopback() {
        return None;
    }
    std::net::TcpStream::connect_timeout(&parsed, std::time::Duration::from_millis(25)).ok()?;
    Some(state)
}

fn can_use_shared_daemon() -> bool {
    // Custom CA, upstream proxy, or org-policy env vars are per-invocation; use an isolated proxy.
    let has_custom_ca = CUSTOM_CA_ENV_KEYS
        .iter()
        .any(|key| env::var_os(key).is_some());
    let has_upstream = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]
        .iter()
        .any(|key| env::var_os(key).is_some());
    let has_org_slug = ["SOCKET_CLI_ORG_SLUG", "SOCKET_ORG_SLUG"]
        .iter()
        .any(|key| {
            env::var_os(key)
                .and_then(|v| v.into_string().ok())
                .is_some_and(|v| !v.trim().is_empty())
        });
    !has_custom_ca && !has_upstream && !has_org_slug
}

fn exec_with_env(
    command: &str,
    command_args: &[String],
    daemon: &DaemonState,
) -> Result<i32, Box<dyn Error + Send + Sync>> {
    let mut cmd = Command::new(command);
    cmd.args(command_args);
    apply_child_env(
        &mut cmd,
        &daemon.proxy_url,
        &daemon.ca_path,
        &daemon.bundle_path,
    );
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let err = cmd.exec();
        Err(err.into())
    }
    #[cfg(not(unix))]
    {
        let status = cmd
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .status()?;
        Ok(status.code().unwrap_or(1))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ExecutionMode {
    Passthrough(Vec<String>),
    RunDaemon,
    WrapCommand(Vec<String>),
}

impl ExecutionMode {
    fn resolve(args: Vec<String>, active: bool) -> Self {
        if args.first().map(String::as_str) == Some("--daemon") {
            Self::RunDaemon
        } else if active {
            Self::Passthrough(args)
        } else {
            Self::WrapCommand(args)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum DaemonResolution {
    Attached(DaemonState),
    Spawned(DaemonState),
    FallbackIsolated,
}

fn try_attach_or_spawn_daemon(directory: &Path, self_exe: Option<&Path>) -> DaemonResolution {
    if let Some(live) = read_live_daemon(directory) {
        return DaemonResolution::Attached(live);
    }
    let Some(exe) = self_exe else {
        return DaemonResolution::FallbackIsolated;
    };
    let Ok(mut child) = Command::new(exe)
        .arg("--daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return DaemonResolution::FallbackIsolated;
    };
    for attempt in 0..45 {
        let delay_ms = if attempt < 5 {
            1
        } else if attempt < 10 {
            2
        } else {
            5
        };
        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        if let Some(live) = read_live_daemon(directory) {
            return DaemonResolution::Spawned(live);
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return DaemonResolution::FallbackIsolated;
        }
    }
    DaemonResolution::FallbackIsolated
}

fn resolve_daemon(
    command: &str,
    directory: &Path,
    self_exe: Option<&Path>,
    shared_daemon_allowed: bool,
) -> DaemonResolution {
    if !shared_daemon_allowed || is_java_build_tool(command) {
        return DaemonResolution::FallbackIsolated;
    }
    try_attach_or_spawn_daemon(directory, self_exe)
}

async fn run_daemon() -> Result<(), Box<dyn Error + Send + Sync>> {
    raise_nofile_limit();
    let directory = data_dir();
    let upstream_proxy = UpstreamProxy::from_environment()?;
    let (cert, key) = ensure_ca(&directory)?;
    let cert_path = directory.join("ca.crt");
    let bundle_path = trust_bundle(&directory, &cert_path, &cert)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    let state = DaemonState {
        pid: std::process::id(),
        proxy_url: format!("http://{address}"),
        ca_path: cert_path.to_string_lossy().into_owned(),
        bundle_path: bundle_path.to_string_lossy().into_owned(),
    };
    let state_path = directory.join(DAEMON_STATE_FILENAME);
    write_file_atomic(&state_path, state.serialize().as_bytes())?;
    set_private_permissions(&state_path, false)?;
    let client = Arc::new(PurlClient::new()?);
    let server =
        tokio::spawn(
            async move { proxy::start(listener, &cert, &key, client, upstream_proxy).await },
        );
    tokio::select! {
        _ = wait_for_termination_signal() => {}
        _ = tokio::time::sleep(std::time::Duration::from_secs(DAEMON_IDLE_TIMEOUT_SECS)) => {}
    }
    server.abort();
    let _ = server.await;
    let _ = fs::remove_file(&state_path);
    Ok(())
}

fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let args: Vec<String> = env::args().skip(1).collect();
    match ExecutionMode::resolve(args, env::var_os(ACTIVE_ENV).is_some()) {
        ExecutionMode::RunDaemon => {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?;
            runtime.block_on(run_daemon())
        }
        ExecutionMode::Passthrough(args) => {
            // Already running inside an active Vowen PURL Guard process tree: exec
            // directly before starting Tokio for zero startup overhead.
            let self_exe = env::current_exe()
                .ok()
                .and_then(|p| fs::canonicalize(p).ok());
            let (command, command_args) = unwrap_target_command(&args, self_exe.as_deref())?;
            let code = exec_passthrough(command, command_args)?;
            std::process::exit(code);
        }
        ExecutionMode::WrapCommand(args) => {
            let self_exe = env::current_exe()
                .ok()
                .and_then(|p| fs::canonicalize(p).ok());
            let (command, command_args) = unwrap_target_command(&args, self_exe.as_deref())?;
            // Default fast path: attach to (or auto-start) the shared background
            // daemon and exec the target command directly without booting Tokio here.
            match resolve_daemon(
                command,
                &data_dir(),
                self_exe.as_deref(),
                can_use_shared_daemon(),
            ) {
                DaemonResolution::Attached(daemon) | DaemonResolution::Spawned(daemon) => {
                    let code = exec_with_env(command, command_args, &daemon)?;
                    std::process::exit(code);
                }
                DaemonResolution::FallbackIsolated => {
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()?;
                    let code = runtime.block_on(run_proxy_session(command, command_args))?;
                    std::process::exit(code);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::BTreeMap,
        sync::atomic::{AtomicU64, Ordering},
    };

    use super::*;

    fn temp_test_dir(prefix: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "vowen-main-test-{prefix}-{}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unwraps_nested_self_invocation_and_rejects_circular_self_exec() {
        let self_exe = env::current_exe()
            .ok()
            .and_then(|p| fs::canonicalize(p).ok())
            .expect("current exe");
        let self_str = self_exe.to_string_lossy().into_owned();
        let nested = vec![
            "--".to_owned(),
            self_str.clone(),
            "--".to_owned(),
            "pnpm".to_owned(),
            "install".to_owned(),
        ];
        let (cmd, rest) = unwrap_target_command(&nested, Some(&self_exe)).unwrap();
        assert_eq!(cmd, "pnpm");
        assert_eq!(rest, &["install".to_owned()]);

        let bare_loop = vec!["--".to_owned(), self_str.clone()];
        assert!(unwrap_target_command(&bare_loop, Some(&self_exe)).is_err());

        assert!(!is_same_executable("anything", None));
        assert!(!is_same_executable("definitely-not-vpg", Some(&self_exe)));

        assert!(unwrap_target_command(&[], Some(&self_exe)).is_err());
        assert!(unwrap_target_command(&["--".to_owned()], Some(&self_exe)).is_err());

        let mut excessive = Vec::new();
        for _ in 0..9 {
            excessive.push("--".to_owned());
            excessive.push(self_str.clone());
        }
        excessive.push("--".to_owned());
        excessive.push("echo".to_owned());
        let err = unwrap_target_command(&excessive, Some(&self_exe)).unwrap_err();
        assert!(err.contains("excessive nested self-invocation"));
    }

    #[test]
    fn reuses_fresh_cached_trust_bundle() {
        let dir = temp_test_dir("ca-cache");
        let ca_path = dir.join("ca.crt");
        let cached = dir.join("client-ca-cached.pem");

        assert!(!is_fresh_cached_bundle(&cached, &ca_path));

        fs::write(&ca_path, "ca").unwrap();
        fs::write(&cached, "").unwrap();
        assert!(!is_fresh_cached_bundle(&cached, &ca_path));

        fs::write(&cached, "bundle").unwrap();
        let past = SystemTime::now() - std::time::Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&cached)
            .unwrap()
            .set_modified(past)
            .unwrap();
        assert!(!is_fresh_cached_bundle(&cached, &ca_path));

        let expired =
            SystemTime::now() - std::time::Duration::from_secs(TRUST_BUNDLE_MAX_AGE_SECS + 120);
        fs::File::options()
            .write(true)
            .open(&ca_path)
            .unwrap()
            .set_modified(expired)
            .unwrap();
        fs::File::options()
            .write(true)
            .open(&cached)
            .unwrap()
            .set_modified(expired)
            .unwrap();
        assert!(!is_fresh_cached_bundle(&cached, &ca_path));

        fs::write(&ca_path, "ca").unwrap();
        fs::write(&cached, "bundle").unwrap();
        assert!(is_fresh_cached_bundle(&cached, &ca_path));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn round_trips_daemon_state() {
        let state = DaemonState {
            pid: 4242,
            proxy_url: "http://127.0.0.1:54321".to_owned(),
            ca_path: "/tmp/ca.crt".to_owned(),
            bundle_path: "/tmp/client-ca-cached.pem".to_owned(),
        };
        assert_eq!(DaemonState::parse(&state.serialize()), Some(state.clone()));

        let noisy = format!("ignored line\nUNKNOWN=foo\n{}", state.serialize());
        assert_eq!(DaemonState::parse(&noisy), Some(state));

        assert_eq!(
            DaemonState::parse("PID=notanumber\nURL=x\nCA=y\nBUNDLE=z"),
            None
        );
        assert_eq!(DaemonState::parse("URL=x\nCA=y\nBUNDLE=z"), None);
        assert_eq!(DaemonState::parse("PID=1\nCA=y\nBUNDLE=z"), None);
        assert_eq!(DaemonState::parse("PID=1\nURL=x\nBUNDLE=z"), None);
        assert_eq!(DaemonState::parse("PID=1\nURL=x\nCA=y"), None);
    }

    #[test]
    fn ensure_ca_generates_sets_permissions_and_reuses() {
        let dir = temp_test_dir("ensure-ca");
        let target = dir.join("nested");
        let (cert1, key1) = ensure_ca(&target).unwrap();
        assert!(cert1.contains("BEGIN CERTIFICATE"));
        assert!(key1.contains("BEGIN PRIVATE KEY"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            let cert_mode = fs::metadata(target.join("ca.crt"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            let key_mode = fs::metadata(target.join("ca.key"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(cert_mode, 0o600);
            assert_eq!(key_mode, 0o600);
        }

        let (cert2, key2) = ensure_ca(&target).unwrap();
        assert_eq!(cert1, cert2);
        assert_eq!(key1, key2);

        let file_as_dir = dir.join("not-a-dir");
        fs::write(&file_as_dir, b"file").unwrap();
        assert!(ensure_ca(&file_as_dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn formats_pem_and_builds_child_environment() {
        let encoded = pem("CERTIFICATE", &[0xAB; 70]);
        assert!(encoded.starts_with("-----BEGIN CERTIFICATE-----\n"));
        assert!(encoded.ends_with("-----END CERTIFICATE-----\n"));
        for line in encoded.lines() {
            if !line.starts_with("-----") {
                assert!(line.len() <= 64);
            }
        }

        let env_map: BTreeMap<String, String> =
            child_environment("http://127.0.0.1:8080", "/tmp/ca.crt", "/tmp/bundle.pem")
                .into_iter()
                .collect();
        assert_eq!(env_map.get("HTTP_PROXY").unwrap(), "http://127.0.0.1:8080");
        assert_eq!(env_map.get("HTTPS_PROXY").unwrap(), "http://127.0.0.1:8080");
        assert_eq!(env_map.get("NO_PROXY").unwrap(), "localhost,127.0.0.1,::1");
        assert_eq!(env_map.get("SSL_CERT_FILE").unwrap(), "/tmp/bundle.pem");
        assert_eq!(env_map.get("NODE_EXTRA_CA_CERTS").unwrap(), "/tmp/ca.crt");
        assert_eq!(env_map.get("MISE_EXTRA_CA_CERTS").unwrap(), "/tmp/ca.crt");
        assert_eq!(env_map.get(ACTIVE_ENV).unwrap(), "1");
        assert!(
            env_map
                .get("NODE_OPTIONS")
                .unwrap()
                .split_whitespace()
                .any(|opt| opt == "--use-openssl-ca")
        );
        assert!(!env_map.contains_key("SOCKET_API_TOKEN"));
        assert!(!env_map.contains_key("SOCKET_API_KEY"));
    }

    #[test]
    fn add_java_proxy_options_handles_empty_existing_and_quotes() {
        let mut values = Vec::new();
        let truststore = PathBuf::from("/tmp/dir\"quoted/java.cacerts");
        add_java_proxy_options(&mut values, "http://127.0.0.1:41234", &truststore);
        assert_eq!(values.len(), 1);
        assert_eq!(values[0].0, "JAVA_TOOL_OPTIONS");
        assert!(values[0].1.contains("-Dhttp.proxyPort=41234"));
        assert!(values[0].1.contains("dir\\\"quoted/java.cacerts"));

        let mut existing = vec![("JAVA_TOOL_OPTIONS".to_owned(), "-Xmx512m".to_owned())];
        add_java_proxy_options(&mut existing, "http://127.0.0.1:41235", &truststore);
        assert_eq!(existing.len(), 1);
        assert!(
            existing[0]
                .1
                .starts_with("-Xmx512m -Dhttp.proxyHost=127.0.0.1")
        );
    }

    #[test]
    fn read_live_daemon_and_try_attach_validate_state_and_connectivity() {
        let dir = temp_test_dir("live-daemon");
        assert!(read_live_daemon(&dir).is_none());

        let state_path = dir.join(DAEMON_STATE_FILENAME);
        fs::write(&state_path, "invalid").unwrap();
        assert!(read_live_daemon(&dir).is_none());

        let write_state = |url: &str| {
            let state = DaemonState {
                pid: 123,
                proxy_url: url.to_owned(),
                ca_path: "/tmp/ca.crt".to_owned(),
                bundle_path: "/tmp/bundle.pem".to_owned(),
            };
            fs::write(&state_path, state.serialize()).unwrap();
        };

        write_state("https://127.0.0.1:8080");
        assert!(read_live_daemon(&dir).is_none());

        write_state("http://not-an-addr");
        assert!(read_live_daemon(&dir).is_none());

        write_state("http://192.0.2.1:8080");
        assert!(read_live_daemon(&dir).is_none());

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{addr}");
        write_state(&url);
        let live = read_live_daemon(&dir).expect("live daemon");
        assert_eq!(live.proxy_url, url);
        assert_eq!(
            try_attach_or_spawn_daemon(&dir, None),
            DaemonResolution::Attached(live.clone())
        );
        assert_eq!(
            resolve_daemon("npm", &dir, None, true),
            DaemonResolution::Attached(live)
        );
        assert_eq!(
            resolve_daemon("mvn", &dir, None, true),
            DaemonResolution::FallbackIsolated
        );
        assert_eq!(
            resolve_daemon("npm", &dir, None, false),
            DaemonResolution::FallbackIsolated
        );

        drop(listener);
        assert!(read_live_daemon(&dir).is_none());
        assert_eq!(
            try_attach_or_spawn_daemon(&dir, None),
            DaemonResolution::FallbackIsolated
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn try_attach_or_spawn_daemon_times_out_when_spawned_process_exits() {
        let dir = temp_test_dir("spawn-timeout");
        assert_eq!(
            try_attach_or_spawn_daemon(&dir, Some(Path::new("/usr/bin/true"))),
            DaemonResolution::FallbackIsolated
        );
        assert_eq!(
            try_attach_or_spawn_daemon(&dir, Some(Path::new("/nonexistent/vowen-missing-exe"))),
            DaemonResolution::FallbackIsolated
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_execution_modes_and_java_tools() {
        assert_eq!(
            ExecutionMode::resolve(vec!["--daemon".to_owned()], false),
            ExecutionMode::RunDaemon
        );
        assert_eq!(
            ExecutionMode::resolve(vec!["--daemon".to_owned()], true),
            ExecutionMode::RunDaemon
        );
        assert_eq!(
            ExecutionMode::resolve(vec!["--".to_owned(), "npm".to_owned()], true),
            ExecutionMode::Passthrough(vec!["--".to_owned(), "npm".to_owned()])
        );
        assert_eq!(
            ExecutionMode::resolve(vec!["--".to_owned(), "npm".to_owned()], false),
            ExecutionMode::WrapCommand(vec!["--".to_owned(), "npm".to_owned()])
        );
        assert!(is_java_build_tool("mvn"));
        assert!(is_java_build_tool("/usr/local/bin/GRADLE"));
        assert!(!is_java_build_tool("npm"));
    }

    #[test]
    fn run_child_executes_commands_with_and_without_env() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let code = runtime
            .block_on(run_child("/bin/sh", &["-c".into(), "exit 0".into()], None))
            .unwrap();
        assert_eq!(code, 0);

        let code = runtime
            .block_on(run_child(
                "/bin/sh",
                &["-c".into(), "exit 7".into()],
                Some(vec![("VPG_TEST_VAR".to_owned(), "1".to_owned())]),
            ))
            .unwrap();
        assert_eq!(code, 7);

        assert!(
            runtime
                .block_on(run_child("/nonexistent/vowen-missing-cmd", &[], None))
                .is_err()
        );
    }

    #[test]
    fn fuzz_daemon_state_and_env_helpers() {
        const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789='\"$`\\;/.\n\x00";
        let mut seed: u64 = 0x517c_c1b7_2722_0a95;
        let mut next = || -> usize {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed as usize
        };

        for _ in 0..2_000 {
            let len = next() % 64;
            let mut s = String::with_capacity(len);
            for _ in 0..len {
                s.push(ALPHABET[next() % ALPHABET.len()] as char);
            }
            let _ = DaemonState::parse(&s);
            let mut vals = Vec::new();
            add_java_proxy_options(&mut vals, &s, Path::new("/tmp/ca.jks"));
            let _ = is_java_build_tool(&s);
        }
    }
}
