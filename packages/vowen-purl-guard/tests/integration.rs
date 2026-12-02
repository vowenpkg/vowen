use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use base64::Engine;
use hudsucker::{
    rcgen::generate_simple_self_signed,
    rustls::{
        ClientConfig, ClientConnection, RootCertStore, StreamOwned,
        crypto::aws_lc_rs,
        pki_types::{CertificateDer, ServerName},
    },
};

const BIN: &str = env!("CARGO_BIN_EXE_vowen-purl-guard");

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("vowen-int-{prefix}-{}-{id}", std::process::id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_verdict_cache(cache_dir: &Path) {
    fs::create_dir_all(cache_dir).unwrap();
    let json = r#"{
  "pkg:npm/evil@1.0.0": {
    "expires_at_secs": 9999999999,
    "verdict": {
      "blocked": true,
      "warning": false,
      "detail": "known malware",
      "cacheable": true
    }
  },
  "pkg:npm/good@1.0.0": {
    "expires_at_secs": 9999999999,
    "verdict": {
      "blocked": false,
      "warning": false,
      "detail": "clean",
      "cacheable": true
    }
  }
}"#;
    fs::write(cache_dir.join("verdicts-anon.json"), json).unwrap();
}

fn base_command(home_dir: &Path, cache_dir: &Path) -> Command {
    let mut cmd = Command::new(BIN);
    for key in [
        "VOWEN_PURL_GUARD_ACTIVE",
        "VOWEN_PURL_GUARD_HOME",
        "VOWEN_PURL_GUARD_CACHE_DIR",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "SSL_CERT_FILE",
        "CURL_CA_BUNDLE",
        "REQUESTS_CA_BUNDLE",
        "PIP_CERT",
        "CARGO_HTTP_CAINFO",
        "GIT_SSL_CAINFO",
        "npm_config_cafile",
        "YARN_HTTPS_CA_FILE_PATH",
        "JAVA_HOME",
        "JAVA_TOOL_OPTIONS",
        "NODE_OPTIONS",
        "SOCKET_API_TOKEN",
        "SOCKET_API_KEY",
        "SOCKET_ORG_SLUG",
        "SOCKET_CLI_ORG_SLUG",
    ] {
        cmd.env_remove(key);
    }
    cmd.env("VOWEN_PURL_GUARD_HOME", home_dir)
        .env("VOWEN_PURL_GUARD_CACHE_DIR", cache_dir);
    cmd
}

#[cfg(unix)]
fn send_signal(pid: u32, signal: &str) {
    let status = Command::new("/bin/kill")
        .args(["-s", signal, &pid.to_string()])
        .status()
        .unwrap();
    assert!(status.success(), "kill -s {signal} {pid} failed");
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn wait_for_daemon_state(home_dir: &Path) -> (u32, SocketAddr, PathBuf) {
    let state_path = home_dir.join("daemon.state");
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if let Ok(text) = fs::read_to_string(&state_path) {
            let mut pid = None;
            let mut url = None;
            let mut ca = None;
            for line in text.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    match k {
                        "PID" => pid = v.parse::<u32>().ok(),
                        "URL" => url = Some(v.to_owned()),
                        "CA" => ca = Some(PathBuf::from(v)),
                        _ => {}
                    }
                }
            }
            if let (Some(pid), Some(url), Some(ca)) = (pid, url, ca)
                && let Some(addr_str) = url.strip_prefix("http://")
                && let Ok(addr) = addr_str.parse::<SocketAddr>()
                && TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok()
            {
                return (pid, addr, ca);
            }
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!(
        "daemon.state did not become ready in {}",
        home_dir.display()
    );
}

fn send_raw_http(addr: SocketAddr, request: &str) -> String {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&buf[..pos]);
                    let content_length = headers
                        .lines()
                        .find_map(|line| {
                            let (k, v) = line.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    if buf.len() >= pos + 4 + content_length {
                        break;
                    }
                }
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(err) => panic!("read error: {err}"),
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn send_https_via_proxy(addr: SocketAddr, ca_path: &Path, host: &str, path: &str) -> String {
    let ca_pem = fs::read_to_string(ca_path).unwrap();
    let b64: String = ca_pem
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .map(str::trim)
        .collect();
    let der = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from(der)).unwrap();
    let config = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();

    let mut tcp = TcpStream::connect(addr).unwrap();
    tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    write!(
        tcp,
        "CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n"
    )
    .unwrap();
    let mut connect_buf = Vec::new();
    let mut byte = [0u8; 1];
    while !connect_buf.ends_with(b"\r\n\r\n") {
        let n = tcp.read(&mut byte).unwrap();
        assert_ne!(n, 0);
        connect_buf.push(byte[0]);
    }
    let connect_resp = String::from_utf8_lossy(&connect_buf);
    assert!(
        connect_resp.starts_with("HTTP/1.1 200"),
        "unexpected CONNECT response: {connect_resp}"
    );

    let server_name = ServerName::try_from(host.to_owned()).unwrap();
    let conn = ClientConnection::new(Arc::new(config), server_name).unwrap();
    let mut tls = StreamOwned::new(conn, tcp);
    write!(
        tls,
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    tls.flush().unwrap();

    let mut response = Vec::new();
    let _ = tls.read_to_end(&mut response);
    String::from_utf8_lossy(&response).into_owned()
}

fn spawn_origin_server(body: &'static str) -> (SocketAddr, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut req = [0u8; 2048];
        let _ = stream.read(&mut req);
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(resp.as_bytes()).unwrap();
    });
    (addr, handle)
}

fn spawn_mock_upstream_proxy(body: &'static str) -> (SocketAddr, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            let n = stream.read(&mut chunk).unwrap();
            assert_ne!(n, 0);
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let connect_req = String::from_utf8_lossy(&buf);
        assert!(
            connect_req.starts_with("CONNECT registry.npmjs.org:"),
            "unexpected upstream request: {connect_req}"
        );
        stream
            .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
            .unwrap();

        buf.clear();
        loop {
            let n = stream.read(&mut chunk).unwrap();
            assert_ne!(n, 0);
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let http_req = String::from_utf8_lossy(&buf);
        assert!(
            http_req.contains("/good/-/good-1.0.0.tgz"),
            "unexpected tunneled request: {http_req}"
        );
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(resp.as_bytes()).unwrap();
    });
    (addr, handle)
}

#[test]
fn cli_usage_errors_circular_self_exec_and_shim_unwrapping() {
    let home = TempDir::new("cli-home");
    let cache = TempDir::new("cli-cache");

    let no_args = base_command(home.path(), cache.path()).output().unwrap();
    assert!(!no_args.status.success());
    assert!(String::from_utf8_lossy(&no_args.stderr).contains("Usage:"));

    let bare_dash = base_command(home.path(), cache.path())
        .arg("--")
        .output()
        .unwrap();
    assert!(!bare_dash.status.success());
    assert!(String::from_utf8_lossy(&bare_dash.stderr).contains("Usage:"));

    let circular = base_command(home.path(), cache.path())
        .args(["--", BIN])
        .output()
        .unwrap();
    assert!(!circular.status.success());
    assert!(String::from_utf8_lossy(&circular.stderr).contains("refused circular self-invocation"));

    let bin_path = Path::new(BIN);
    let bin_dir = bin_path.parent().unwrap();
    let bin_name = bin_path.file_name().unwrap();
    let path_circular = base_command(home.path(), cache.path())
        .env("PATH", bin_dir)
        .arg("--")
        .arg(bin_name)
        .output()
        .unwrap();
    assert!(!path_circular.status.success());
    assert!(
        String::from_utf8_lossy(&path_circular.stderr).contains("refused circular self-invocation")
    );

    let mut excessive_args = Vec::new();
    for _ in 0..9 {
        excessive_args.push("--");
        excessive_args.push(BIN);
    }
    excessive_args.extend(["--", "/bin/sh", "-c", "exit 0"]);
    let excessive = base_command(home.path(), cache.path())
        .args(&excessive_args)
        .output()
        .unwrap();
    assert!(!excessive.status.success());
    assert!(
        String::from_utf8_lossy(&excessive.stderr).contains("excessive nested self-invocation")
    );

    let unwrapped = base_command(home.path(), cache.path())
        .env("VOWEN_PURL_GUARD_ACTIVE", "1")
        .args(["--", BIN, "--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(unwrapped.status.success());
}

#[test]
fn active_env_passthrough_success_and_missing_command() {
    let home = TempDir::new("active-home");
    let cache = TempDir::new("active-cache");

    let ok = base_command(home.path(), cache.path())
        .env("VOWEN_PURL_GUARD_ACTIVE", "1")
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(ok.status.success());

    let missing = base_command(home.path(), cache.path())
        .env("VOWEN_PURL_GUARD_ACTIVE", "1")
        .args(["--", "/nonexistent/vowen-missing-cmd"])
        .output()
        .unwrap();
    assert!(!missing.status.success());
}

#[test]
fn data_dir_fallbacks_and_custom_ca_trust_bundle() {
    let custom_cert = generate_simple_self_signed(vec!["custom.local".into()]).unwrap();
    let ca_dir = TempDir::new("custom-ca");
    let custom_ca_path = ca_dir.path().join("custom.pem");
    fs::write(&custom_ca_path, custom_cert.cert.pem()).unwrap();

    // HOME fallback when VOWEN_PURL_GUARD_HOME is unset.
    let home_dir = TempDir::new("home-fallback");
    let cache_dir = TempDir::new("home-fallback-cache");
    let mut cmd = base_command(home_dir.path(), cache_dir.path());
    cmd.env_remove("VOWEN_PURL_GUARD_HOME")
        .env("HOME", home_dir.path())
        .env("SSL_CERT_FILE", &custom_ca_path)
        .args(["--", "/bin/sh", "-c", "exit 0"]);
    let out = cmd.output().unwrap();
    assert!(out.status.success());
    assert!(home_dir.path().join(".vowen/purl-guard/ca.crt").is_file());

    // Relative .vowen/purl-guard fallback when both VOWEN_PURL_GUARD_HOME and HOME are unset.
    let cwd_dir = TempDir::new("cwd-fallback");
    let mut cmd = base_command(cwd_dir.path(), cache_dir.path());
    cmd.env_remove("VOWEN_PURL_GUARD_HOME")
        .env_remove("HOME")
        .env("SSL_CERT_FILE", &custom_ca_path)
        .current_dir(cwd_dir.path())
        .args(["--", "/bin/sh", "-c", "exit 0"]);
    let out = cmd.output().unwrap();
    assert!(out.status.success());
    assert!(cwd_dir.path().join(".vowen/purl-guard/ca.crt").is_file());

    // Invalid SSL_CERT_FILE fails in trust_bundle.
    let invalid_ca = base_command(home_dir.path(), cache_dir.path())
        .env("SSL_CERT_FILE", home_dir.path().join("does-not-exist.pem"))
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(!invalid_ca.status.success());
    assert!(
        String::from_utf8_lossy(&invalid_ca.stderr)
            .contains("does not point to a readable CA file")
    );

    // Invalid SOCKET_ORG_SLUG fails fast before spawning the child command.
    let invalid_org = base_command(home_dir.path(), cache_dir.path())
        .env("SOCKET_ORG_SLUG", "../escape")
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(!invalid_org.status.success());
    assert!(
        String::from_utf8_lossy(&invalid_org.stderr).contains("Invalid Socket organization slug")
    );
}

#[test]
fn daemon_lifecycle_mitm_and_signal_handlers() {
    let home = TempDir::new("daemon-home");
    let cache = TempDir::new("daemon-cache");
    write_verdict_cache(cache.path());

    // Start daemon directly and test HTTP + HTTPS MITM proxy flows.
    let mut daemon = base_command(home.path(), cache.path())
        .arg("--daemon")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let (pid, addr, ca_path) = wait_for_daemon_state(home.path());
    assert_eq!(pid, daemon.id());

    let (origin_addr, origin_handle) = spawn_origin_server("origin-ok");
    let ok_resp = send_raw_http(
        addr,
        &format!(
            "GET http://{origin_addr}/hello HTTP/1.1\r\nHost: {origin_addr}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert!(ok_resp.starts_with("HTTP/1.1 200 OK"), "resp: {ok_resp}");
    assert!(ok_resp.ends_with("origin-ok"), "resp: {ok_resp}");
    origin_handle.join().unwrap();

    let no_host = send_raw_http(addr, "GET /missing-host HTTP/1.0\r\n\r\n");
    assert!(
        no_host.starts_with("HTTP/1.1 400 Bad Request")
            || no_host.starts_with("HTTP/1.0 400 Bad Request"),
        "resp: {no_host}"
    );

    let unparseable_artifact = send_raw_http(
        addr,
        "GET http://registry.npmjs.org/invalid/path.tgz HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n",
    );
    assert!(
        unparseable_artifact.starts_with("HTTP/1.1 403 Forbidden"),
        "resp: {unparseable_artifact}"
    );
    assert!(unparseable_artifact.contains("unknown package artifact"));

    let blocked_http = send_raw_http(
        addr,
        "GET http://registry.npmjs.org/evil/-/evil-1.0.0.tgz HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n",
    );
    assert!(
        blocked_http.starts_with("HTTP/1.1 403 Forbidden"),
        "resp: {blocked_http}"
    );
    assert!(blocked_http.contains("pkg:npm/evil@1.0.0"));

    let blocked_https = send_https_via_proxy(
        addr,
        &ca_path,
        "registry.npmjs.org",
        "/evil/-/evil-1.0.0.tgz",
    );
    assert!(
        blocked_https.starts_with("HTTP/1.1 403 Forbidden"),
        "resp: {blocked_https}"
    );

    let unparseable_https =
        send_https_via_proxy(addr, &ca_path, "registry.npmjs.org", "/invalid/path.tgz");
    assert!(
        unparseable_https.starts_with("HTTP/1.1 403 Forbidden"),
        "resp: {unparseable_https}"
    );

    #[cfg(unix)]
    {
        send_signal(pid, "TERM");
        let status = daemon.wait().unwrap();
        assert!(status.success());
        assert!(!home.path().join("daemon.state").exists());
    }

    // Verify SIGINT and SIGHUP also cleanly terminate --daemon.
    #[cfg(unix)]
    for sig in ["INT", "HUP"] {
        let mut child: Child = base_command(home.path(), cache.path())
            .arg("--daemon")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let (sig_pid, _, _) = wait_for_daemon_state(home.path());
        send_signal(sig_pid, sig);
        let status = child.wait().unwrap();
        assert!(status.success(), "daemon failed on SIG{sig}");
    }

    // Test auto-spawn + exec_with_env failure (which flushes profraw) + attach to live daemon.
    let auto_home = TempDir::new("auto-daemon");
    // Seed a noisy non-loopback daemon.state so read_live_daemon exercises parse noise & non-loopback rejection.
    fs::write(
        auto_home.path().join("daemon.state"),
        "noisy-line\nEXTRA=ignored\nPID=999999\nURL=http://192.0.2.1:8080\nCA=/tmp/x\nBUNDLE=/tmp/y\n",
    )
    .unwrap();
    let exec_err = base_command(auto_home.path(), cache.path())
        .args(["--", "/nonexistent/vowen-missing-cmd"])
        .output()
        .unwrap();
    assert!(!exec_err.status.success());
    let (auto_pid, _, _) = wait_for_daemon_state(auto_home.path());

    // Second failing command hits try_attach_or_spawn_daemon's live-daemon early return and flushes profraw.
    let attach_err = base_command(auto_home.path(), cache.path())
        .args(["--", "/nonexistent/vowen-missing-cmd"])
        .output()
        .unwrap();
    assert!(!attach_err.status.success());

    let attach_ok: Output = base_command(auto_home.path(), cache.path())
        .env("SOCKET_API_TOKEN", "secret-token")
        .env("SOCKET_API_KEY", "secret-key")
        .env("NODE_OPTIONS", "--max-old-space-size=512")
        .args([
            "--",
            "/bin/sh",
            "-c",
            "test \"$VOWEN_PURL_GUARD_ACTIVE\" = 1 && test -n \"$HTTP_PROXY\" && test -z \"$SOCKET_API_TOKEN\" && test -z \"$SOCKET_API_KEY\" && echo \"$NODE_OPTIONS\" | grep -q -- --use-openssl-ca",
        ])
        .output()
        .unwrap();
    assert!(attach_ok.status.success());

    let node_opt_idempotent = base_command(auto_home.path(), cache.path())
        .env("NODE_OPTIONS", "--use-openssl-ca")
        .args([
            "--",
            "/bin/sh",
            "-c",
            "test \"$NODE_OPTIONS\" = '--use-openssl-ca'",
        ])
        .output()
        .unwrap();
    assert!(node_opt_idempotent.status.success());

    #[cfg(unix)]
    {
        send_signal(auto_pid, "TERM");
        let deadline = Instant::now() + Duration::from_secs(5);
        while auto_home.path().join("daemon.state").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn isolated_proxy_session_upstream_and_signal_forwarding() {
    if let Ok(proxy_url) = std::env::var("VPG_TEST_FETCH_URL_VIA_PROXY") {
        let proxy_addr: SocketAddr = std::env::var("HTTP_PROXY")
            .unwrap()
            .strip_prefix("http://")
            .unwrap()
            .parse()
            .unwrap();
        let resp = send_raw_http(
            proxy_addr,
            &format!(
                "GET {proxy_url} HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n"
            ),
        );
        assert!(resp.starts_with("HTTP/1.1 200 OK"), "resp: {resp}");
        assert!(resp.ends_with("upstream-allowed"), "resp: {resp}");
        return;
    }

    let home = TempDir::new("session-home");
    let cache = TempDir::new("session-cache");
    write_verdict_cache(cache.path());

    let custom_cert = generate_simple_self_signed(vec!["custom.local".into()]).unwrap();
    let custom_ca_path = home.path().join("custom.pem");
    fs::write(&custom_ca_path, custom_cert.cert.pem()).unwrap();

    let (upstream_addr, upstream_handle) = spawn_mock_upstream_proxy("upstream-allowed");
    let current_test_exe = std::env::current_exe().unwrap();
    let out = base_command(home.path(), cache.path())
        .env("HTTPS_PROXY", format!("http://{upstream_addr}"))
        .env("SSL_CERT_FILE", &custom_ca_path)
        .env("NODE_OPTIONS", "--max-old-space-size=512")
        .env(
            "VPG_TEST_FETCH_URL_VIA_PROXY",
            "http://registry.npmjs.org/good/-/good-1.0.0.tgz",
        )
        .args([
            "--",
            current_test_exe.to_str().unwrap(),
            "--exact",
            "isolated_proxy_session_upstream_and_signal_forwarding",
            "--nocapture",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    upstream_handle.join().unwrap();

    // Empty SSL_CERT_FILE causes background PurlClient::new() to return Err cleanly.
    let empty_ca_path = home.path().join("empty.pem");
    fs::write(&empty_ca_path, "").unwrap();
    let empty_ca_run = base_command(home.path(), cache.path())
        .env("SSL_CERT_FILE", &empty_ca_path)
        .args(["--", "/bin/sh", "-c", "sleep 0.2"])
        .output()
        .unwrap();
    assert!(empty_ca_run.status.success());

    // Second run with same custom CA hits existing client-ca-<digest>.pem file.
    // Also test NODE_OPTIONS already containing --use-openssl-ca so branch is flushed.
    let cached_run = base_command(home.path(), cache.path())
        .env("SSL_CERT_FILE", &custom_ca_path)
        .env("NODE_OPTIONS", "--use-openssl-ca")
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(cached_run.status.success());

    // Exercise is_fresh_cached_bundle false branches (empty and stale) in vowen-purl-guard binary.
    let bundle_home = TempDir::new("bundle-home");
    fs::create_dir_all(bundle_home.path().join("daemon.state")).unwrap();
    let empty_cached_bundle = bundle_home.path().join("client-ca-cached.pem");
    fs::write(&empty_cached_bundle, "").unwrap();
    let run_empty_cached = base_command(bundle_home.path(), cache.path())
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(run_empty_cached.status.success());

    // Rewrite ca.crt so its mtime is newer than client-ca-cached.pem, triggering stale cache rebuild.
    let ca_crt = fs::read_to_string(bundle_home.path().join("ca.crt")).unwrap();
    let past = std::time::SystemTime::now() - Duration::from_secs(120);
    fs::File::options()
        .write(true)
        .open(&empty_cached_bundle)
        .unwrap()
        .set_modified(past)
        .unwrap();
    fs::write(bundle_home.path().join("ca.crt"), ca_crt).unwrap();
    let run_stale_cached = base_command(bundle_home.path(), cache.path())
        .args(["--", "/bin/sh", "-c", "exit 0"])
        .output()
        .unwrap();
    assert!(run_stale_cached.status.success());

    // Signal forwarding in run_proxy_session / run_child.
    #[cfg(unix)]
    {
        let mut child = base_command(home.path(), cache.path())
            .env("SSL_CERT_FILE", &custom_ca_path)
            .args(["--", "/bin/sleep", "30"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        thread::sleep(Duration::from_millis(250));
        send_signal(child.id(), "TERM");
        let status = child.wait().unwrap();
        assert_eq!(status.code(), Some(143));
    }
}

#[test]
fn java_mvn_and_gradle_truststore_flows() {
    let home = TempDir::new("java-home");
    let cache = TempDir::new("java-cache");
    let tools_bin = TempDir::new("java-tools");
    let fake_jdk = TempDir::new("fake-jdk");
    let fake_jre = TempDir::new("fake-jre");

    fs::create_dir_all(fake_jdk.path().join("bin")).unwrap();
    fs::create_dir_all(fake_jdk.path().join("lib/security")).unwrap();
    fs::write(
        fake_jdk.path().join("lib/security/cacerts"),
        b"dummy-cacerts",
    )
    .unwrap();
    fs::write(fake_jdk.path().join("bin/java"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(fake_jdk.path().join("bin/keytool"), "#!/bin/sh\nexit 0\n").unwrap();

    fs::create_dir_all(fake_jre.path().join("bin")).unwrap();
    fs::create_dir_all(fake_jre.path().join("jre/lib/security")).unwrap();
    fs::write(
        fake_jre.path().join("jre/lib/security/cacerts"),
        b"dummy-jre-cacerts",
    )
    .unwrap();
    fs::write(fake_jre.path().join("bin/java"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(fake_jre.path().join("bin/keytool"), "#!/bin/sh\nexit 0\n").unwrap();

    let mvn_path = tools_bin.path().join("mvn");
    fs::write(
        &mvn_path,
        "#!/bin/sh\ncase \"$JAVA_TOOL_OPTIONS\" in\n  *\"-Djavax.net.ssl.trustStore=\"*) exit 0 ;;\n  *) echo \"bad JAVA_TOOL_OPTIONS: $JAVA_TOOL_OPTIONS\" >&2; exit 1 ;;\nesac\n",
    )
    .unwrap();
    let gradle_path = tools_bin.path().join("gradle");
    fs::write(
        &gradle_path,
        "#!/bin/sh\ncase \"$JAVA_TOOL_OPTIONS\" in\n  \"-Xmx256m -Dhttp.proxyHost=\"*) exit 0 ;;\n  *) echo \"bad JAVA_TOOL_OPTIONS: $JAVA_TOOL_OPTIONS\" >&2; exit 1 ;;\nesac\n",
    )
    .unwrap();
    let path_java = tools_bin.path().join("java");
    fs::write(
        &path_java,
        format!(
            "#!/bin/sh\necho '    java.home = {}' >&2\n",
            fake_jre.path().display()
        ),
    )
    .unwrap();

    #[cfg(unix)]
    {
        make_executable(&fake_jdk.path().join("bin/java"));
        make_executable(&fake_jdk.path().join("bin/keytool"));
        make_executable(&fake_jre.path().join("bin/java"));
        make_executable(&fake_jre.path().join("bin/keytool"));
        make_executable(&mvn_path);
        make_executable(&gradle_path);
        make_executable(&path_java);
    }

    // 1. mvn with JAVA_HOME creates truststore.
    let out = base_command(home.path(), cache.path())
        .env("JAVA_HOME", fake_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let truststore_name = fs::read_dir(home.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .find(|name| name.starts_with("java-truststore-") && name.ends_with(".cacerts"))
        .expect("truststore file created in step 1");

    // 2. Second mvn run hits cached java-truststore-*.cacerts.
    let out2 = base_command(home.path(), cache.path())
        .env("JAVA_HOME", fake_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(out2.status.success());

    // 3. gradle with JAVA_HOME unset discovers java.home via PATH and uses jre/lib/security/cacerts.
    let gradle_out = base_command(home.path(), cache.path())
        .env("PATH", tools_bin.path())
        .env("JAVA_TOOL_OPTIONS", "-Xmx256m")
        .args(["--", gradle_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        gradle_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&gradle_out.stderr)
    );

    // 4. Error: missing JAVA_HOME and no java in PATH.
    let empty_bin = TempDir::new("empty-bin");
    let no_java = base_command(home.path(), cache.path())
        .env("PATH", empty_bin.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!no_java.status.success());
    assert!(String::from_utf8_lossy(&no_java.stderr).contains("JAVA_HOME"));

    // 5. Error: missing cacerts.
    let broken_jdk = TempDir::new("broken-jdk");
    let missing_cacerts = base_command(home.path(), cache.path())
        .env("JAVA_HOME", broken_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!missing_cacerts.status.success());
    assert!(String::from_utf8_lossy(&missing_cacerts.stderr).contains("trust store is missing"));

    // 6. Error: cacerts exists, but bin/keytool is missing.
    fs::create_dir_all(broken_jdk.path().join("lib/security")).unwrap();
    fs::write(broken_jdk.path().join("lib/security/cacerts"), b"dummy").unwrap();
    let missing_keytool = base_command(home.path(), cache.path())
        .env("JAVA_HOME", broken_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!missing_keytool.status.success());
    assert!(String::from_utf8_lossy(&missing_keytool.stderr).contains("missing java or keytool"));

    // 7. Error: keytool exits non-zero.
    fs::create_dir_all(broken_jdk.path().join("bin")).unwrap();
    fs::write(broken_jdk.path().join("bin/java"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(
        broken_jdk.path().join("bin/keytool"),
        "#!/bin/sh\necho keytool-boom >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        make_executable(&broken_jdk.path().join("bin/java"));
        make_executable(&broken_jdk.path().join("bin/keytool"));
    }
    let keytool_fail = base_command(home.path(), cache.path())
        .env("JAVA_HOME", broken_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!keytool_fail.status.success());
    assert!(String::from_utf8_lossy(&keytool_fail.stderr).contains("keytool-boom"));

    // 8. Error: keytool exists as a non-executable file (Command::output fails).
    let nonexec_jdk = TempDir::new("nonexec-jdk");
    fs::create_dir_all(nonexec_jdk.path().join("bin")).unwrap();
    fs::create_dir_all(nonexec_jdk.path().join("lib/security")).unwrap();
    fs::write(nonexec_jdk.path().join("lib/security/cacerts"), b"dummy").unwrap();
    fs::write(nonexec_jdk.path().join("bin/java"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(nonexec_jdk.path().join("bin/keytool"), "not-executable").unwrap();
    #[cfg(unix)]
    make_executable(&nonexec_jdk.path().join("bin/java"));
    let keytool_spawn_err = base_command(home.path(), cache.path())
        .env("JAVA_HOME", nonexec_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!keytool_spawn_err.status.success());

    // 9. Error and race paths on fs::rename(&staging, &output).
    let rename_err_home = TempDir::new("rename-err-home");
    fs::copy(
        home.path().join("ca.crt"),
        rename_err_home.path().join("ca.crt"),
    )
    .unwrap();
    fs::copy(
        home.path().join("ca.key"),
        rename_err_home.path().join("ca.key"),
    )
    .unwrap();
    fs::create_dir_all(rename_err_home.path().join(&truststore_name)).unwrap();
    let rename_err = base_command(rename_err_home.path(), cache.path())
        .env("JAVA_HOME", fake_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!rename_err.status.success());

    let race_home = TempDir::new("race-home");
    let race_jdk = TempDir::new("race-jdk");
    fs::create_dir_all(race_jdk.path().join("bin")).unwrap();
    fs::create_dir_all(race_jdk.path().join("lib/security")).unwrap();
    fs::write(
        race_jdk.path().join("lib/security/cacerts"),
        b"dummy-cacerts",
    )
    .unwrap();
    fs::write(race_jdk.path().join("bin/java"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(
        race_jdk.path().join("bin/keytool"),
        "#!/bin/sh\nprev=\"\"\nfor arg in \"$@\"; do\n  if [ \"$prev\" = \"-keystore\" ]; then\n    dir=$(/usr/bin/dirname \"$arg\")\n    base=$(/usr/bin/basename \"$arg\")\n    tmp=\"${base#.java-truststore-}\"\n    digest=\"${tmp#*-}\"\n    digest=\"${digest%.tmp}\"\n    /bin/mv \"$arg\" \"$dir/java-truststore-$digest.cacerts\"\n    exit 0\n  fi\n  prev=\"$arg\"\ndone\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        make_executable(&race_jdk.path().join("bin/java"));
        make_executable(&race_jdk.path().join("bin/keytool"));
    }
    let race_ok = base_command(race_home.path(), cache.path())
        .env("JAVA_HOME", race_jdk.path())
        .args(["--", mvn_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        race_ok.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&race_ok.stderr)
    );
}
