#![cfg_attr(coverage_nightly, feature(coverage_attribute))]

use std::{
    borrow::Cow,
    env,
    error::Error,
    fs,
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const ACTIVE_ENV: &str = "VOWEN_PURL_GUARD_ACTIVE";
const DAEMON_STATE_FILENAME: &str = "daemon.state";
const VPG_VERSION_TAG: &str = concat!("vpg-version:", env!("CARGO_PKG_VERSION"), "\n");
#[used]
static VPG_VERSION_TAG_BYTES: &[u8] = VPG_VERSION_TAG.as_bytes();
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

fn data_dir_with(env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> PathBuf {
    env_get("VOWEN_PURL_GUARD_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            env_get("HOME")
                .or_else(|| env_get("USERPROFILE"))
                .map(|home| PathBuf::from(home).join(".vowen/purl-guard"))
        })
        .unwrap_or_else(|| PathBuf::from(".vowen/purl-guard"))
}

#[cfg(test)]
fn data_dir() -> PathBuf {
    data_dir_with(&|k| env::var_os(k))
}

struct DaemonState {
    pid: u32,
    proxy_url: String,
    ca_path: String,
    bundle_path: String,
}

impl DaemonState {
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
    let parsed: SocketAddr = addr.parse().ok()?;
    if !parsed.ip().is_loopback() {
        return None;
    }
    TcpStream::connect_timeout(&parsed, Duration::from_millis(25)).ok()?;
    Some(state)
}

fn is_java_build_tool(command: &str) -> bool {
    let executable = Path::new(command)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(command)
        .to_ascii_lowercase();
    matches!(executable.as_str(), "mvn" | "gradle")
}

fn can_use_shared_daemon_with(env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    let has_custom_ca = CUSTOM_CA_ENV_KEYS.iter().any(|key| env_get(key).is_some());
    let has_upstream = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]
        .iter()
        .any(|key| env_get(key).is_some());
    let has_org_slug = ["SOCKET_CLI_ORG_SLUG", "SOCKET_ORG_SLUG"]
        .iter()
        .any(|key| {
            env_get(key)
                .and_then(|v| v.into_string().ok())
                .is_some_and(|v| !v.trim().is_empty())
        });
    !has_custom_ca && !has_upstream && !has_org_slug
}

#[cfg(windows)]
const DAEMON_EXE_NAME: &str = "vowen-purl-guard.exe";
#[cfg(not(windows))]
const DAEMON_EXE_NAME: &str = "vowen-purl-guard";

fn resolve_daemon_exe() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?;
    let resolved = fs::canonicalize(&exe).unwrap_or(exe);
    let candidate = resolved.parent()?.join(DAEMON_EXE_NAME);
    candidate.is_file().then_some(candidate)
}

fn try_attach_or_spawn_daemon(directory: &Path, daemon_exe: Option<&Path>) -> Option<DaemonState> {
    let exe = daemon_exe?;
    let mut child = Command::new(exe)
        .arg("--daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    for attempt in 0..45 {
        let delay_ms = if attempt < 5 {
            1
        } else if attempt < 10 {
            2
        } else {
            5
        };
        std::thread::sleep(Duration::from_millis(delay_ms));
        if let Some(live) = read_live_daemon(directory) {
            return Some(live);
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return None;
        }
    }
    None
}

fn resolve_node_options(existing: Option<std::ffi::OsString>) -> Option<Cow<'static, str>> {
    match existing {
        Some(raw) if !raw.is_empty() => {
            let mut options = raw.to_string_lossy().into_owned();
            if !options
                .split_whitespace()
                .any(|option| option == "--use-openssl-ca")
            {
                options.push_str(" --use-openssl-ca");
                return Some(Cow::Owned(options));
            }
            None
        }
        _ => Some(Cow::Borrowed("--use-openssl-ca")),
    }
}

fn apply_child_env_with(
    cmd: &mut Command,
    daemon: &DaemonState,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) {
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
        cmd.env(key, &daemon.proxy_url);
    }
    for key in ["NO_PROXY", "no_proxy"] {
        cmd.env(key, "localhost,127.0.0.1,::1");
    }
    for key in CUSTOM_CA_ENV_KEYS {
        cmd.env(key, &daemon.bundle_path);
    }
    cmd.env(ACTIVE_ENV, "1")
        .env("NODE_EXTRA_CA_CERTS", &daemon.ca_path)
        .env("MISE_EXTRA_CA_CERTS", &daemon.ca_path)
        .env("VPG_CA_CERT_PATH", &daemon.ca_path)
        .env("NODE_USE_ENV_PROXY", "1")
        .env("npm_config_strict_ssl", "true")
        .env("YARN_ENABLE_STRICT_SSL", "true")
        .env("NODE_TLS_REJECT_UNAUTHORIZED", "1");
    if let Some(options) = resolve_node_options(env_get("NODE_OPTIONS")) {
        cmd.env("NODE_OPTIONS", options.as_ref());
    }
}

fn shell_quote(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

const PROXY_ENV_KEYS: &[&str] = &[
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
];

const STATIC_EXPORT_ENV_KEYS: &[&str] = &[
    ACTIVE_ENV,
    "NODE_EXTRA_CA_CERTS",
    "MISE_EXTRA_CA_CERTS",
    "VPG_CA_CERT_PATH",
    "NODE_USE_ENV_PROXY",
    "npm_config_strict_ssl",
    "YARN_ENABLE_STRICT_SSL",
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "NODE_OPTIONS",
    "NO_PROXY",
    "no_proxy",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum ShellKind {
    Posix(&'static str),
    Fish,
    Pwsh,
    Cmd,
    Nu,
    Elvish,
    Xonsh,
}

impl ShellKind {
    fn parse(shell: &str) -> Self {
        match shell {
            "fish" => Self::Fish,
            "pwsh" | "powershell" => Self::Pwsh,
            "cmd" | "cmd.exe" => Self::Cmd,
            "nu" | "nushell" => Self::Nu,
            "elvish" => Self::Elvish,
            "xonsh" => Self::Xonsh,
            "sh" | "dash" | "ash" => Self::Posix("sh"),
            "bash" => Self::Posix("bash"),
            _ => Self::Posix("zsh"),
        }
    }
}

fn detect_shell(env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> &'static str {
    if let Some(raw) = env_get("SHELL") {
        let s = raw.to_string_lossy();
        let base = s
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .strip_suffix(".exe")
            .unwrap_or_else(|| s.rsplit(['/', '\\']).next().unwrap_or(""));
        match base {
            "fish" => return "fish",
            "bash" => return "bash",
            "zsh" => return "zsh",
            "sh" | "dash" | "ash" => return "sh",
            "pwsh" | "powershell" => return "pwsh",
            "nu" | "nushell" => return "nu",
            "elvish" => return "elvish",
            "xonsh" => return "xonsh",
            "cmd" => return "cmd",
            _ => {}
        }
    }
    if env_get("MSYSTEM").is_some() {
        return "bash";
    }
    if env_get("PSModulePath").is_some() {
        return "pwsh";
    }
    if env_get("COMSPEC").is_some() {
        return "cmd";
    }
    "zsh"
}

fn to_msys_posix_path(path: &str) -> Cow<'_, str> {
    let bytes = path.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = path[2..].replace('\\', "/");
        return Cow::Owned(format!("/{drive}{rest}"));
    }
    Cow::Borrowed(path)
}

fn push_unset_var(out: &mut String, kind: ShellKind, key: &str) {
    match kind {
        ShellKind::Fish => {
            out.push_str("set -e ");
            out.push_str(key);
            out.push('\n');
        }
        ShellKind::Pwsh => {
            out.push_str("Remove-Item Env:");
            out.push_str(key);
            out.push_str(" -ErrorAction SilentlyContinue\n");
        }
        ShellKind::Cmd => {
            out.push_str("set ");
            out.push_str(key);
            out.push_str("=\r\n");
        }
        ShellKind::Nu => {
            out.push_str("hide-env --ignore-errors ");
            out.push_str(key);
            out.push('\n');
        }
        ShellKind::Elvish => {
            out.push_str("unset-env ");
            out.push_str(key);
            out.push('\n');
        }
        ShellKind::Xonsh => {
            out.push_str("del $");
            out.push_str(key);
            out.push('\n');
        }
        ShellKind::Posix(_) => {
            out.push_str("unset ");
            out.push_str(key);
            out.push('\n');
        }
    }
}

fn format_env_exports(daemon: &DaemonState, shell: &str) -> String {
    format_env_exports_with(daemon, shell, &|k| env::var_os(k))
}

fn format_env_exports_with(
    daemon: &DaemonState,
    shell: &str,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> String {
    let kind = ShellKind::parse(shell);
    let mut out = String::with_capacity(1024);
    for key in ["SOCKET_API_TOKEN", "SOCKET_API_KEY"] {
        push_unset_var(&mut out, kind, key);
    }

    let mut push_var = |key: &str, value: &str| match kind {
        ShellKind::Fish => {
            out.push_str("set -gx ");
            out.push_str(key);
            out.push(' ');
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
        ShellKind::Pwsh => {
            out.push_str("$env:");
            out.push_str(key);
            out.push_str(" = ");
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
        ShellKind::Cmd => {
            out.push_str("set ");
            out.push_str(key);
            out.push('=');
            out.push_str(value);
            out.push_str("\r\n");
        }
        ShellKind::Nu => {
            out.push_str("$env.");
            out.push_str(key);
            out.push_str(" = ");
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
        ShellKind::Elvish => {
            out.push_str("set-env ");
            out.push_str(key);
            out.push(' ');
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
        ShellKind::Xonsh => {
            out.push('$');
            out.push_str(key);
            out.push_str(" = ");
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
        ShellKind::Posix(_) => {
            out.push_str("export ");
            out.push_str(key);
            out.push('=');
            out.push_str(&shell_quote(value));
            out.push('\n');
        }
    };

    for key in PROXY_ENV_KEYS {
        push_var(key, &daemon.proxy_url);
    }
    for key in ["NO_PROXY", "no_proxy"] {
        push_var(key, "localhost,127.0.0.1,::1");
    }
    for key in CUSTOM_CA_ENV_KEYS {
        push_var(key, &daemon.bundle_path);
    }
    push_var(ACTIVE_ENV, "1");
    push_var("NODE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_var("MISE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_var("VPG_CA_CERT_PATH", &daemon.ca_path);
    push_var("NODE_USE_ENV_PROXY", "1");
    push_var("npm_config_strict_ssl", "true");
    push_var("YARN_ENABLE_STRICT_SSL", "true");
    push_var("NODE_TLS_REJECT_UNAUTHORIZED", "1");

    let node_options = match env_get("NODE_OPTIONS") {
        Some(raw) if !raw.is_empty() => {
            let mut options = raw.to_string_lossy().into_owned();
            if !options
                .split_whitespace()
                .any(|option| option == "--use-openssl-ca")
            {
                options.push_str(" --use-openssl-ca");
            }
            options
        }
        _ => "--use-openssl-ca".to_owned(),
    };
    push_var("NODE_OPTIONS", &node_options);
    out
}

fn format_deactivate_script(shell: &str) -> String {
    let kind = ShellKind::parse(shell);
    let mut out = String::with_capacity(512);
    for key in PROXY_ENV_KEYS
        .iter()
        .chain(CUSTOM_CA_ENV_KEYS.iter())
        .chain(STATIC_EXPORT_ENV_KEYS.iter())
    {
        push_unset_var(&mut out, kind, key);
    }
    out
}

fn format_activate_script(vpg_bin: &str, shell: &str) -> String {
    let quoted = shell_quote(vpg_bin);
    match ShellKind::parse(shell) {
        ShellKind::Fish => format!("{quoted} env fish | source\n"),
        ShellKind::Pwsh => format!("Invoke-Expression (& {quoted} env pwsh | Out-String)\n"),
        ShellKind::Cmd => format!("for /f \"delims=\" %%i in ('\"{vpg_bin}\" env cmd') do %%i\r\n"),
        ShellKind::Nu => format!("{quoted} env nu | load-env\n"),
        ShellKind::Elvish => format!("eval ({quoted} env elvish | slurp)\n"),
        ShellKind::Xonsh => format!("execx($({quoted} env xonsh))\n"),
        ShellKind::Posix(target) => format!("eval \"$({quoted} env {target})\"\n"),
    }
}

fn format_shims_activate_script(shims_dir: &str, shell: &str) -> String {
    let quoted = shell_quote(shims_dir);
    match ShellKind::parse(shell) {
        ShellKind::Fish => format!("fish_add_path -p {quoted}\n"),
        ShellKind::Pwsh => format!("$env:PATH = {quoted} + ';' + $env:PATH\n"),
        ShellKind::Cmd => format!("set PATH={shims_dir};%PATH%\r\n"),
        ShellKind::Nu => format!("$env.PATH = ($env.PATH | prepend {quoted})\n"),
        ShellKind::Elvish => format!("set paths = [{quoted} $@paths]\n"),
        ShellKind::Xonsh => format!("$PATH.insert(0, {quoted})\n"),
        ShellKind::Posix(_) => {
            let posix_dir = to_msys_posix_path(shims_dir);
            let posix_quoted = shell_quote(&posix_dir);
            format!("export PATH={posix_quoted}:\"$PATH\"\n")
        }
    }
}

fn build_target_command(command: &str, command_args: &[String]) -> Command {
    #[cfg(windows)]
    {
        let lower = command.to_ascii_lowercase();
        if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            let mut cmd = Command::new("cmd.exe");
            cmd.arg("/C").arg(command).args(command_args);
            return cmd;
        }
    }
    let mut cmd = Command::new(command);
    cmd.args(command_args);
    cmd
}

fn shell_activation_state(
    daemon: Option<&DaemonState>,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> &'static str {
    if env_get(ACTIVE_ENV).is_none() {
        return "inactive";
    }
    if let Some(d) = daemon
        && env_get("HTTPS_PROXY")
            .and_then(|v| v.into_string().ok())
            .as_deref()
            != Some(d.proxy_url.as_str())
    {
        return "stale (re-run vpg env)";
    }
    "activated"
}

fn format_completion_script(shell: &str) -> String {
    const SUBCOMMANDS: &str =
        "activate deactivate env exec x status doctor which bin-paths completion reshim stop help";
    match ShellKind::parse(shell) {
        ShellKind::Fish => format!(
            "complete -c vpg -f\ncomplete -c vpg -n '__fish_use_subcommand' -a '{SUBCOMMANDS}'\ncomplete -c vpg -l shims -d 'Activate shims only'\ncomplete -c vpg -l unset -d 'Unset exported env'\ncomplete -c vpg -l json -d 'JSON output'\ncomplete -c vpg -l dotenv -d 'Dotenv output'\ncomplete -c vpg -s q -l quiet -d 'Suppress info output'\n"
        ),
        ShellKind::Pwsh => format!(
            "Register-ArgumentCompleter -Native -CommandName vpg -ScriptBlock {{\n  param($wordToComplete, $commandAst, $cursorPosition)\n  @({SUBCOMMANDS_PWSH}) | Where-Object {{ $_ -like \"$wordToComplete*\" }} | ForEach-Object {{ [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }}\n}}\n",
            SUBCOMMANDS_PWSH = "'activate','deactivate','env','exec','x','status','doctor','which','bin-paths','completion','reshim','stop','help','--shims','--unset','--json','--dotenv','--quiet','--version','--help','--describe'"
        ),
        ShellKind::Posix("bash") => format!(
            "_vpg_completions() {{\n  local cur=\"${{COMP_WORDS[COMP_CWORD]}}\"\n  COMPREPLY=($(compgen -W \"{SUBCOMMANDS} --shims --unset --json --dotenv --quiet --version --help --describe\" -- \"$cur\"))\n}}\ncomplete -F _vpg_completions vpg\n"
        ),
        _ => format!(
            "#compdef vpg\n_vpg() {{\n  local -a cmds=({SUBCOMMANDS})\n  _describe 'command' cmds\n}}\ncompdef _vpg vpg\n"
        ),
    }
}

fn format_env_dotenv(
    daemon: &DaemonState,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> String {
    let mut out = String::with_capacity(1024);
    let mut push_kv = |k: &str, v: &str| {
        out.push_str(k);
        out.push('=');
        out.push_str(&json_escape(v));
        out.push('\n');
    };
    for key in PROXY_ENV_KEYS {
        push_kv(key, &daemon.proxy_url);
    }
    for key in ["NO_PROXY", "no_proxy"] {
        push_kv(key, "localhost,127.0.0.1,::1");
    }
    for key in CUSTOM_CA_ENV_KEYS {
        push_kv(key, &daemon.bundle_path);
    }
    push_kv(ACTIVE_ENV, "1");
    push_kv("NODE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_kv("MISE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_kv("VPG_CA_CERT_PATH", &daemon.ca_path);
    push_kv("NODE_USE_ENV_PROXY", "1");
    push_kv("npm_config_strict_ssl", "true");
    push_kv("YARN_ENABLE_STRICT_SSL", "true");
    push_kv("NODE_TLS_REJECT_UNAUTHORIZED", "1");
    let node_options =
        resolve_node_options(env_get("NODE_OPTIONS")).unwrap_or(Cow::Borrowed("--use-openssl-ca"));
    push_kv("NODE_OPTIONS", &node_options);
    out
}

fn is_quiet(args: &[String], env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    if args.iter().any(|a| a == "-q" || a == "--quiet") {
        return true;
    }
    env_get("VPG_QUIET")
        .map(|v| {
            let s = v.to_string_lossy();
            s == "1" || s.eq_ignore_ascii_case("true")
        })
        .unwrap_or(false)
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn format_describe_json() -> String {
    format!(
        "{{\"name\":\"vpg\",\"version\":{},\"commands\":[\"activate\",\"deactivate\",\"env\",\"exec\",\"x\",\"status\",\"doctor\",\"which\",\"bin-paths\",\"completion\",\"reshim\",\"stop\",\"help\"],\"flags\":[\"--shims\",\"--unset\",\"--json\",\"--dotenv\",\"-q\",\"--quiet\",\"--version\",\"--help\",\"--describe\"],\"shells\":[\"zsh\",\"bash\",\"sh\",\"fish\",\"pwsh\",\"cmd\",\"nu\",\"elvish\",\"xonsh\"],\"env_vars\":[\"VOWEN_PURL_GUARD_HOME\",\"VOWEN_PURL_GUARD_ACTIVE\",\"VPG_QUIET\"]}}\n",
        json_escape(env!("CARGO_PKG_VERSION"))
    )
}

fn format_status_json(dir: &Path, env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> String {
    let daemon = read_live_daemon(dir);
    let shell_state = shell_activation_state(daemon.as_ref(), env_get);
    if let Some(d) = daemon {
        format!(
            "{{\"daemon\":\"running\",\"pid\":{},\"url\":{},\"ca\":{},\"bundle\":{},\"shell\":{}}}\n",
            d.pid,
            json_escape(&d.proxy_url),
            json_escape(&d.ca_path),
            json_escape(&d.bundle_path),
            json_escape(shell_state),
        )
    } else {
        format!(
            "{{\"daemon\":\"stopped\",\"shell\":{}}}\n",
            json_escape(shell_state)
        )
    }
}

fn format_doctor_json(
    data_dir: &Path,
    shims_dir: &Path,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> String {
    let daemon = read_live_daemon(data_dir);
    let shell_state = shell_activation_state(daemon.as_ref(), env_get);
    let shim_count = fs::read_dir(shims_dir)
        .map(|entries| entries.filter_map(Result::ok).count())
        .unwrap_or(0);
    let shims_on_path = env_get("PATH")
        .map(|raw| env::split_paths(&raw).any(|p| p == shims_dir))
        .unwrap_or(false);
    let daemon_json = if let Some(ref d) = daemon {
        format!(
            "{{\"status\":\"running\",\"pid\":{},\"url\":{},\"ca_exists\":{},\"bundle_exists\":{}}}",
            d.pid,
            json_escape(&d.proxy_url),
            Path::new(&d.ca_path).is_file(),
            Path::new(&d.bundle_path).is_file(),
        )
    } else {
        "{\"status\":\"stopped\"}".to_owned()
    };
    format!(
        "{{\"version\":{},\"data_dir\":{},\"shims_dir\":{},\"shim_count\":{},\"shims_on_path\":{},\"daemon\":{},\"shell\":{}}}\n",
        json_escape(env!("CARGO_PKG_VERSION")),
        json_escape(&data_dir.to_string_lossy()),
        json_escape(&shims_dir.to_string_lossy()),
        shim_count,
        shims_on_path,
        daemon_json,
        json_escape(shell_state),
    )
}

fn format_env_json(
    daemon: &DaemonState,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> String {
    let mut out = String::from("{");
    let mut first = true;
    let mut push_kv = |k: &str, v: &str| {
        if !first {
            out.push(',');
        }
        first = false;
        out.push_str(&json_escape(k));
        out.push(':');
        out.push_str(&json_escape(v));
    };
    for key in PROXY_ENV_KEYS {
        push_kv(key, &daemon.proxy_url);
    }
    for key in ["NO_PROXY", "no_proxy"] {
        push_kv(key, "localhost,127.0.0.1,::1");
    }
    for key in CUSTOM_CA_ENV_KEYS {
        push_kv(key, &daemon.bundle_path);
    }
    push_kv(ACTIVE_ENV, "1");
    push_kv("NODE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_kv("MISE_EXTRA_CA_CERTS", &daemon.ca_path);
    push_kv("VPG_CA_CERT_PATH", &daemon.ca_path);
    push_kv("NODE_USE_ENV_PROXY", "1");
    push_kv("npm_config_strict_ssl", "true");
    push_kv("YARN_ENABLE_STRICT_SSL", "true");
    push_kv("NODE_TLS_REJECT_UNAUTHORIZED", "1");
    let node_options =
        resolve_node_options(env_get("NODE_OPTIONS")).unwrap_or(Cow::Borrowed("--use-openssl-ca"));
    push_kv("NODE_OPTIONS", &node_options);
    out.push_str("}\n");
    out
}

fn format_status_with(dir: &Path, env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> String {
    let daemon = read_live_daemon(dir);
    let shell_state = shell_activation_state(daemon.as_ref(), env_get);
    if let Some(daemon) = daemon {
        format!(
            "daemon: running (pid {}, url {})\nca: {}\nbundle: {}\nshell: {}\n",
            daemon.pid, daemon.proxy_url, daemon.ca_path, daemon.bundle_path, shell_state
        )
    } else {
        format!("daemon: stopped\nshell: {shell_state}\n")
    }
}

fn format_doctor(
    data_dir: &Path,
    shims_dir: &Path,
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
) -> String {
    let daemon = read_live_daemon(data_dir);
    let shell_state = shell_activation_state(daemon.as_ref(), env_get);
    let shim_count = fs::read_dir(shims_dir)
        .map(|entries| entries.filter_map(Result::ok).count())
        .unwrap_or(0);
    let shims_on_path = env_get("PATH")
        .map(|raw| env::split_paths(&raw).any(|p| p == shims_dir))
        .unwrap_or(false);
    let daemon_line = if let Some(ref d) = daemon {
        format!(
            "running (pid {}, url {}, ca_exists={}, bundle_exists={})",
            d.pid,
            d.proxy_url,
            Path::new(&d.ca_path).is_file(),
            Path::new(&d.bundle_path).is_file()
        )
    } else {
        "stopped".to_owned()
    };
    let mut out = format!(
        "vpg: {}\ndata_dir: {}\nshims_dir: {} (count={}, on_path={})\ndaemon: {}\nshell: {}\n",
        env!("CARGO_PKG_VERSION"),
        data_dir.display(),
        shims_dir.display(),
        shim_count,
        shims_on_path,
        daemon_line,
        shell_state
    );
    let shell = detect_shell(env_get);
    if !shims_on_path {
        out.push_str(&format!("hint: eval \"$(vpg activate {shell} --shims)\"\n"));
    }
    if shell_state.starts_with("stale") {
        out.push_str(&format!("hint: eval \"$(vpg env {shell})\"\n"));
    }
    out
}

fn cmd_stop_with(dir: &Path, quiet: bool) -> Result<(), Box<dyn Error>> {
    let state_path = dir.join(DAEMON_STATE_FILENAME);
    let Some(daemon) = read_live_daemon(dir) else {
        let _ = fs::remove_file(&state_path);
        if !quiet {
            println!("vpg daemon is not running");
        }
        return Ok(());
    };
    let pid_str = daemon.pid.to_string();
    #[cfg(windows)]
    let status = Command::new("taskkill")
        .args(["/PID", &pid_str, "/F"])
        .status()?;
    #[cfg(not(windows))]
    let status = Command::new("kill").arg(&pid_str).status()?;
    let _ = fs::remove_file(&state_path);
    if !status.success() {
        return Err(format!("failed to stop vpg daemon (pid {})", daemon.pid).into());
    }
    if !quiet {
        println!("stopped vpg daemon (pid {})", daemon.pid);
    }
    Ok(())
}

#[cfg(test)]
fn cmd_stop(dir: &Path) -> Result<(), Box<dyn Error>> {
    cmd_stop_with(dir, false)
}

#[cfg(any(not(unix), test))]
fn is_stale_shim_bytes(bytes: &[u8]) -> bool {
    let tag = VPG_VERSION_TAG.as_bytes();
    !bytes.windows(tag.len()).any(|w| w == tag)
}

#[cfg(any(not(unix), test))]
fn replace_file_atomically(src: &Path, dst: &Path) -> std::io::Result<()> {
    let tmp = dst.with_extension("vpg.tmp");
    let old = dst.with_extension("vpg.old");
    fs::copy(src, &tmp)?;
    let moved_old = if dst.exists() {
        fs::rename(dst, &old).is_ok()
    } else {
        false
    };
    if let Err(err) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        if moved_old {
            let _ = fs::rename(&old, dst);
        }
        return Err(err);
    }
    if moved_old {
        let _ = fs::remove_file(&old);
    }
    Ok(())
}

fn cmd_reshim(vpg_exe: &Path, shims_dir: &Path) -> Result<usize, Box<dyn Error>> {
    if !shims_dir.is_dir() {
        return Ok(0);
    }
    let mut refreshed = 0usize;
    for entry in fs::read_dir(shims_dir)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.ends_with(".vpg.old") || name_str.ends_with(".vpg.tmp") {
            let _ = fs::remove_file(&path);
            continue;
        }
        #[cfg(unix)]
        {
            let _ = fs::remove_file(&path);
            std::os::unix::fs::symlink(vpg_exe, &path)?;
            refreshed += 1;
        }
        #[cfg(not(unix))]
        {
            let needs_update = fs::read(&path)
                .map(|b| is_stale_shim_bytes(&b))
                .unwrap_or(true);
            if needs_update {
                replace_file_atomically(vpg_exe, &path)?;
                refreshed += 1;
            }
        }
    }
    Ok(refreshed)
}

fn exec_command(mut cmd: Command) -> Result<i32, Box<dyn Error>> {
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

fn invoked_shim_name(arg0: &str) -> Option<&str> {
    let file_name = Path::new(arg0).file_name()?.to_str()?;
    let stem = file_name.strip_suffix(".exe").unwrap_or(file_name);
    if stem.is_empty() || stem == "vpg" || stem == "vowen-purl-guard" {
        return None;
    }
    Some(file_name)
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn resolve_real_binary(name: &str, skip_dir: Option<&Path>) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    let skip_canonical = skip_dir.and_then(|d| fs::canonicalize(d).ok());
    for dir in env::split_paths(&path_var) {
        if let Some(skip) = skip_dir {
            if dir == skip {
                continue;
            }
            if let Some(ref skip_canon) = skip_canonical
                && fs::canonicalize(&dir).ok().as_ref() == Some(skip_canon)
            {
                continue;
            }
        }
        #[cfg(windows)]
        {
            let stem = name.strip_suffix(".exe").unwrap_or(name);
            let pathext = env::var_os("PATHEXT")
                .map(|v| v.to_string_lossy().into_owned())
                .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_owned());
            for ext in pathext.split(';').filter(|e| !e.is_empty()) {
                let candidate = dir.join(format!("{stem}{ext}"));
                if is_executable_file(&candidate) {
                    return Some(candidate);
                }
            }
        }
        #[cfg(not(windows))]
        {
            let candidate = dir.join(name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn parse_target_command(args: &[String]) -> Option<(&str, &[String])> {
    let slice = if args.first().map(String::as_str) == Some("--") {
        &args[1..]
    } else {
        args
    };
    let (command, rest) = slice.split_first()?;
    Some((command.as_str(), rest))
}

fn run_target_with(
    command: &str,
    command_args: &[String],
    daemon_args: &[String],
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    daemon_exe: &dyn Fn() -> Option<PathBuf>,
    exec: &mut dyn FnMut(Command) -> Result<i32, Box<dyn Error>>,
) -> Result<i32, Box<dyn Error>> {
    if env_get(ACTIVE_ENV).is_some() {
        return exec(build_target_command(command, command_args));
    }
    if can_use_shared_daemon_with(env_get) && !is_java_build_tool(command) {
        let dir = data_dir_with(env_get);
        if let Some(daemon) = read_live_daemon(&dir)
            .or_else(|| try_attach_or_spawn_daemon(&dir, daemon_exe().as_deref()))
        {
            let mut cmd = build_target_command(command, command_args);
            apply_child_env_with(&mut cmd, &daemon, env_get);
            return exec(cmd);
        }
    }
    if let Some(exe) = daemon_exe() {
        let mut cmd = Command::new(exe);
        if daemon_args.first().map(String::as_str) != Some("--") {
            cmd.arg("--");
        }
        cmd.args(daemon_args);
        return exec(cmd);
    }
    Err("vowen-purl-guard daemon binary not found".into())
}

fn dispatch_with_runner(
    arg0: &str,
    args: &[String],
    env_get: &dyn Fn(&str) -> Option<std::ffi::OsString>,
    daemon_exe: &dyn Fn() -> Option<PathBuf>,
    exec: &mut dyn FnMut(Command) -> Result<i32, Box<dyn Error>>,
) -> Result<Option<i32>, Box<dyn Error>> {
    if let Some(shim_name) = invoked_shim_name(arg0) {
        let shim_dir = Path::new(arg0).parent();
        let real = resolve_real_binary(shim_name, shim_dir)
            .ok_or_else(|| format!("vpg: could not find real `{shim_name}` on PATH"))?;
        let real_str = real.to_string_lossy().into_owned();
        let mut daemon_args = Vec::with_capacity(args.len() + 2);
        daemon_args.push("--".to_owned());
        daemon_args.push(real_str.clone());
        daemon_args.extend(args.iter().cloned());
        return run_target_with(&real_str, args, &daemon_args, env_get, daemon_exe, exec).map(Some);
    }

    let resolve_self_exe = || {
        env::current_exe()
            .ok()
            .and_then(|p| fs::canonicalize(&p).ok().or(Some(p)))
    };
    let resolve_shims_dir = || {
        resolve_self_exe().and_then(|exe| {
            exe.parent()
                .and_then(|p| p.parent())
                .map(|p| p.join("shims"))
        })
    };

    let quiet = is_quiet(args, env_get);
    let trimmed_args: Vec<String> = args
        .iter()
        .skip_while(|a| *a == "-q" || *a == "--quiet")
        .cloned()
        .collect();
    let args = trimmed_args.as_slice();

    match args.first().map(String::as_str) {
        Some("--help" | "-h" | "help") => {
            println!(
                "vpg {}\n\nUsage:\n  vpg [--] <command> [args...]\n  vpg exec|x [--] <command> [args...]\n  vpg activate [shell] [--shims]\n  vpg deactivate [shell]\n  vpg env [shell] [--unset] [--json] [--dotenv]\n  vpg completion [shell]\n  vpg status [--json]\n  vpg doctor [--json]\n  vpg which <command>\n  vpg bin-paths\n  vpg reshim [-q|--quiet]\n  vpg stop [-q|--quiet]\n  vpg --describe\n  vpg --version",
                env!("CARGO_PKG_VERSION")
            );
            return Ok(None);
        }
        Some("--describe") => {
            print!("{}", format_describe_json());
            return Ok(None);
        }
        Some("exec" | "x") => {
            let (command, command_args) =
                parse_target_command(&args[1..]).ok_or("usage: vpg exec -- <command> [args...]")?;
            return run_target_with(command, command_args, &args[1..], env_get, daemon_exe, exec)
                .map(Some);
        }
        Some("--version" | "-V") => {
            println!("vpg {}", env!("CARGO_PKG_VERSION"));
            return Ok(None);
        }
        Some("status") => {
            let json = args[1..].iter().any(|a| a == "--json");
            let dir = data_dir_with(env_get);
            if json {
                print!("{}", format_status_json(&dir, env_get));
            } else {
                print!("{}", format_status_with(&dir, env_get));
            }
            return Ok(None);
        }
        Some("doctor") => {
            let json = args[1..].iter().any(|a| a == "--json");
            let dir = data_dir_with(env_get);
            let shims_dir = resolve_shims_dir().unwrap_or_else(|| dir.join("shims"));
            if json {
                print!("{}", format_doctor_json(&dir, &shims_dir, env_get));
            } else {
                print!("{}", format_doctor(&dir, &shims_dir, env_get));
            }
            return Ok(None);
        }
        Some("which") => {
            let tool = args
                .get(1)
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .ok_or("usage: vpg which <command>")?;
            let shims_dir = resolve_shims_dir();
            let real = resolve_real_binary(tool, shims_dir.as_deref())
                .ok_or_else(|| format!("vpg: could not find `{tool}` on PATH"))?;
            println!("{}", real.display());
            return Ok(None);
        }
        Some("bin-paths") => {
            let shims_dir =
                resolve_shims_dir().unwrap_or_else(|| data_dir_with(env_get).join("shims"));
            println!("{}", shims_dir.display());
            return Ok(None);
        }
        Some("completion") => {
            let shell = args
                .get(1)
                .map(String::as_str)
                .unwrap_or_else(|| detect_shell(env_get));
            print!("{}", format_completion_script(shell));
            return Ok(None);
        }
        Some("stop") => {
            cmd_stop_with(&data_dir_with(env_get), quiet)?;
            return Ok(None);
        }
        Some("reshim") => {
            let exe = resolve_self_exe().ok_or("could not resolve vpg binary path")?;
            let shims_dir = exe
                .parent()
                .and_then(|p| p.parent())
                .map(|p| p.join("shims"))
                .ok_or("could not resolve shims directory")?;
            let count = cmd_reshim(&exe, &shims_dir)?;
            if !quiet {
                println!("refreshed {count} shims");
            }
            return Ok(None);
        }
        Some("env") => {
            let unset = args[1..].iter().any(|a| a == "--unset");
            let json = args[1..].iter().any(|a| a == "--json");
            let dotenv = args[1..].iter().any(|a| a == "--dotenv");
            let shell = args[1..]
                .iter()
                .find(|a| !a.starts_with('-'))
                .map(String::as_str)
                .unwrap_or_else(|| detect_shell(env_get));
            if unset {
                print!("{}", format_deactivate_script(shell));
                return Ok(None);
            }
            let dir = data_dir_with(env_get);
            let daemon = read_live_daemon(&dir)
                .or_else(|| try_attach_or_spawn_daemon(&dir, daemon_exe().as_deref()))
                .ok_or("vowen-purl-guard daemon could not be started")?;
            if json {
                print!("{}", format_env_json(&daemon, env_get));
            } else if dotenv {
                print!("{}", format_env_dotenv(&daemon, env_get));
            } else {
                print!("{}", format_env_exports(&daemon, shell));
            }
            return Ok(None);
        }
        Some("deactivate") => {
            let shell = args
                .get(1)
                .map(String::as_str)
                .unwrap_or_else(|| detect_shell(env_get));
            print!("{}", format_deactivate_script(shell));
            return Ok(None);
        }
        Some("activate") => {
            let shims_mode = args[1..].iter().any(|a| a == "--shims");
            let shell = args[1..]
                .iter()
                .find(|a| !a.starts_with('-'))
                .map(String::as_str)
                .unwrap_or_else(|| detect_shell(env_get));
            if shims_mode {
                let shims_dir =
                    resolve_shims_dir().unwrap_or_else(|| data_dir_with(env_get).join("shims"));
                print!(
                    "{}",
                    format_shims_activate_script(&shims_dir.to_string_lossy(), shell)
                );
                return Ok(None);
            }
            let exe = resolve_self_exe().unwrap_or_else(|| PathBuf::from("vpg"));
            print!("{}", format_activate_script(&exe.to_string_lossy(), shell));
            return Ok(None);
        }
        _ => {}
    }

    if let Some((command, command_args)) = parse_target_command(args) {
        return run_target_with(command, command_args, args, env_get, daemon_exe, exec).map(Some);
    }
    if let Some(exe) = daemon_exe() {
        let mut cmd = Command::new(exe);
        cmd.args(args);
        return exec(cmd).map(Some);
    }
    Err("usage: vpg -- <command> [args...]".into())
}

#[cfg_attr(coverage_nightly, coverage(off))] // CLI entrypoint calls std::process::exit
fn main() -> Result<(), Box<dyn Error>> {
    std::hint::black_box(VPG_VERSION_TAG_BYTES);
    let mut raw_args = env::args();
    let arg0 = raw_args.next().unwrap_or_default();
    let args: Vec<String> = raw_args.collect();
    if let Some(code) = dispatch_with_runner(
        &arg0,
        &args,
        &|k| env::var_os(k),
        &resolve_daemon_exe,
        &mut exec_command,
    )? {
        std::process::exit(code);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        net::TcpListener,
        os::unix::fs::PermissionsExt,
        sync::atomic::{AtomicU64, Ordering},
    };

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = env::temp_dir().join(format!(
            "vpg-test-{prefix}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_target_commands_and_java_tools() {
        let args = vec!["--".into(), "npm".into(), "test".into()];
        let (cmd, rest) = parse_target_command(&args).unwrap();
        assert_eq!(cmd, "npm");
        assert_eq!(rest, &["test".to_string()]);
        let direct = vec!["npm".into(), "test".into()];
        assert_eq!(parse_target_command(&direct).unwrap().0, "npm");
        assert!(parse_target_command(&[]).is_none());
        assert!(is_java_build_tool("mvn"));
        assert!(is_java_build_tool("/usr/bin/gradle"));
        assert!(!is_java_build_tool("npm"));
    }

    #[test]
    fn formats_shell_env_and_activate_scripts() {
        let state = DaemonState {
            pid: 42,
            proxy_url: "http://127.0.0.1:8080".into(),
            ca_path: "/tmp/ca.crt".into(),
            bundle_path: "/tmp/bundle.pem".into(),
        };
        let posix = format_env_exports(&state, "zsh");
        assert!(posix.contains("unset SOCKET_API_TOKEN\nunset SOCKET_API_KEY\n"));
        assert!(posix.contains("export HTTPS_PROXY='http://127.0.0.1:8080'\n"));
        assert!(posix.contains("export VOWEN_PURL_GUARD_ACTIVE='1'\n"));
        assert!(posix.contains("export MISE_EXTRA_CA_CERTS='/tmp/ca.crt'\n"));
        let dotenv = format_env_dotenv(&state, &|_| None);
        assert!(dotenv.contains("MISE_EXTRA_CA_CERTS=\"/tmp/ca.crt\"\n"));
        let env_json = format_env_json(&state, &|_| None);
        assert!(env_json.contains("\"MISE_EXTRA_CA_CERTS\":\"/tmp/ca.crt\""));
        let deactivate = format_deactivate_script("zsh");
        assert!(deactivate.contains("unset MISE_EXTRA_CA_CERTS\n"));

        let fish = format_env_exports(&state, "fish");
        assert!(fish.contains("set -e SOCKET_API_TOKEN\nset -e SOCKET_API_KEY\n"));
        assert!(fish.contains("set -gx HTTPS_PROXY 'http://127.0.0.1:8080'\n"));
        let pwsh_existing = format_env_exports_with(&state, "pwsh", &|k| {
            (k == "NODE_OPTIONS").then(|| "--use-openssl-ca".into())
        });
        assert!(pwsh_existing.contains("$env:NODE_OPTIONS = '--use-openssl-ca'\n"));

        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
        assert_eq!(
            format_activate_script("/bin/vpg", "zsh"),
            "eval \"$('/bin/vpg' env zsh)\"\n"
        );
        assert_eq!(
            format_activate_script("/bin/vpg", "bash"),
            "eval \"$('/bin/vpg' env bash)\"\n"
        );
        assert_eq!(
            format_activate_script("/bin/vpg", "fish"),
            "'/bin/vpg' env fish | source\n"
        );
        assert_eq!(
            format_activate_script("/bin/vpg", "pwsh"),
            "Invoke-Expression (& '/bin/vpg' env pwsh | Out-String)\n"
        );
        let pwsh = format_env_exports(&state, "pwsh");
        assert!(pwsh.contains("Remove-Item Env:SOCKET_API_TOKEN"));
        assert!(pwsh.contains("$env:HTTPS_PROXY = 'http://127.0.0.1:8080'\n"));
        assert_eq!(
            format_activate_script("/bin/vpg", "cmd"),
            "for /f \"delims=\" %%i in ('\"/bin/vpg\" env cmd') do %%i\r\n"
        );
        let cmd_env = format_env_exports(&state, "cmd");
        assert!(cmd_env.contains("set SOCKET_API_TOKEN=\r\n"));
        assert!(cmd_env.contains("set HTTPS_PROXY=http://127.0.0.1:8080\r\n"));
        assert!(!is_stale_shim_bytes(VPG_VERSION_TAG.as_bytes()));
        assert!(is_stale_shim_bytes(b"old-binary"));
        let _ = build_target_command("npm.cmd", &["--version".into()]);
        let status_stopped = format_status_with(Path::new("/nonexistent/vpg-status"), &|_| None);
        assert!(status_stopped.contains("daemon: stopped\nshell: inactive\n"));
    }

    #[test]
    fn detects_multicall_shim_invocations_and_executable_files() {
        assert_eq!(invoked_shim_name("/Users/x/.vowen/vpg/bin/vpg"), None);
        assert_eq!(invoked_shim_name("vpg.exe"), None);
        assert_eq!(invoked_shim_name("vowen-purl-guard"), None);
        assert_eq!(
            invoked_shim_name("/Users/x/.vowen/vpg/shims/cargo"),
            Some("cargo")
        );
        assert_eq!(invoked_shim_name("npm"), Some("npm"));

        let root = temp_dir("bins");
        assert!(!is_executable_file(&root.join("missing")));
        assert!(!is_executable_file(&root));

        let non_exec = root.join("tool");
        fs::write(&non_exec, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&non_exec, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!is_executable_file(&non_exec));

        let exec_file = root.join("mytool");
        fs::write(&exec_file, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&exec_file, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(is_executable_file(&exec_file));
        assert_eq!(resolve_real_binary("definitely-missing-tool", None), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_daemon_state_and_checks_liveness() {
        let state = DaemonState::parse(
            "IGNORED\nUNKNOWN=1\nPID=42\nURL=http://127.0.0.1:8080\nCA=/a\nBUNDLE=/b\n",
        )
        .unwrap();
        assert_eq!(state.proxy_url, "http://127.0.0.1:8080");
        assert_eq!(state.ca_path, "/a");
        assert_eq!(state.bundle_path, "/b");
        assert!(DaemonState::parse("URL=http://127.0.0.1:8080\n").is_none());

        let dir = temp_dir("daemon");
        assert!(read_live_daemon(&dir).is_none());

        fs::write(
            dir.join(DAEMON_STATE_FILENAME),
            "PID=1\nURL=http://8.8.8.8:8080\nCA=/a\nBUNDLE=/b\n",
        )
        .unwrap();
        assert!(read_live_daemon(&dir).is_none());

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        fs::write(
            dir.join(DAEMON_STATE_FILENAME),
            format!("PID=1\nURL=http://127.0.0.1:{port}\nCA=/a\nBUNDLE=/b\n"),
        )
        .unwrap();
        assert!(read_live_daemon(&dir).is_some());
        // resolve_real_binary skipping a directory actually on PATH
        assert!(resolve_real_binary("echo", Some(Path::new("/usr/bin"))).is_some());

        // try_attach_or_spawn_daemon succeeding when spawned daemon writes daemon.state
        let spawn_dir = temp_dir("spawn");
        let fake_daemon = spawn_dir.join("fake-daemon.sh");
        fs::write(
            &fake_daemon,
            format!(
                "#!/bin/sh\nsleep 0.02\nprintf 'PID=1\\nURL=http://127.0.0.1:{port}\\nCA=/a\\nBUNDLE=/b\\n' > '{}/{}'\n",
                spawn_dir.display(),
                DAEMON_STATE_FILENAME
            ),
        )
        .unwrap();
        fs::set_permissions(&fake_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&spawn_dir, Some(&fake_daemon)).is_some());

        // try_attach_or_spawn_daemon timing out when spawned process stays alive without writing state
        let timeout_dir = temp_dir("timeout");
        let slow_daemon = timeout_dir.join("slow-daemon.sh");
        fs::write(&slow_daemon, "#!/bin/sh\nsleep 1\n").unwrap();
        fs::set_permissions(&slow_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&timeout_dir, Some(&slow_daemon)).is_none());
        let _ = fs::remove_dir_all(timeout_dir);

        drop(listener);
        assert!(read_live_daemon(&dir).is_none());

        assert!(try_attach_or_spawn_daemon(&dir, None).is_none());
        assert!(try_attach_or_spawn_daemon(&dir, Some(Path::new("/usr/bin/false"))).is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn applies_child_env_and_handles_exec_error() {
        let state = DaemonState {
            pid: 42,
            proxy_url: "http://127.0.0.1:8080".into(),
            ca_path: "/tmp/ca.crt".into(),
            bundle_path: "/tmp/bundle.pem".into(),
        };
        let mut cmd = Command::new("/bin/echo");
        apply_child_env_with(&mut cmd, &state, &|k| env::var_os(k));
        assert!(
            cmd.get_envs().any(|(k, v)| {
                k == "MISE_EXTRA_CA_CERTS" && v == Some(std::ffi::OsStr::new("/tmp/ca.crt"))
            })
        );
        assert!(exec_command(Command::new("/nonexistent/vpg-binary")).is_err());
    }

    #[test]
    fn fuzz_daemon_state_and_shell_quoting() {
        const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789='\"$`\\;/.\n\x00";
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = || -> usize {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed as usize
        };

        const FUZZ_SHELLS: [&str; 9] = [
            "zsh", "bash", "sh", "fish", "pwsh", "cmd", "nu", "elvish", "xonsh",
        ];
        for i in 0..10_000 {
            let len = next() % 64;
            let mut s = String::with_capacity(len);
            for _ in 0..len {
                s.push(ALPHABET[next() % ALPHABET.len()] as char);
            }
            let _ = DaemonState::parse(&s);
            let _ = invoked_shim_name(&s);
            let quoted = shell_quote(&s);
            assert!(quoted.starts_with('\'') && quoted.ends_with('\''));

            let _ = to_msys_posix_path(&s);
            let escaped = json_escape(&s);
            assert!(escaped.starts_with('"') && escaped.ends_with('"'));
            assert!(!escaped.contains('\n') && !escaped.contains('\r'));
            let _ = format_shims_activate_script(&s, FUZZ_SHELLS[i % FUZZ_SHELLS.len()]);
            assert!(!format_completion_script(&s).is_empty());
            let _ = is_quiet(std::slice::from_ref(&s), &|_| None);
            let _ = detect_shell(&|k| (k == "SHELL").then(|| std::ffi::OsString::from(&s)));

            let node_opt_res = resolve_node_options(Some(std::ffi::OsString::from(&s)));
            if let Some(ref opts) = node_opt_res {
                assert!(opts.split_whitespace().any(|o| o == "--use-openssl-ca"));
            } else {
                assert!(s.split_whitespace().any(|o| o == "--use-openssl-ca"));
            }

            let _ = parse_target_command(&[s.clone(), "--flag".to_owned()]);
        }

        const FUZZ_CMDS: [&str; 14] = [
            "activate",
            "deactivate",
            "env",
            "exec",
            "x",
            "status",
            "doctor",
            "which",
            "bin-paths",
            "completion",
            "help",
            "--version",
            "--help",
            "--describe",
        ];
        const FUZZ_FLAGS: [&str; 6] = ["--shims", "--unset", "--json", "--dotenv", "-q", "--quiet"];
        let no_env = |_: &str| None;
        let no_daemon = || None;
        let mut noop_runner = |_: Command| Ok(0);
        for i in 0..2_000 {
            let cmd = FUZZ_CMDS[i % FUZZ_CMDS.len()].to_owned();
            let flag = FUZZ_FLAGS[next() % FUZZ_FLAGS.len()].to_owned();
            let shell = FUZZ_SHELLS[next() % FUZZ_SHELLS.len()].to_owned();
            let _ = dispatch_with_runner(
                "vpg",
                &[cmd, flag, shell],
                &no_env,
                &no_daemon,
                &mut noop_runner,
            );
        }
        assert_eq!(
            resolve_node_options(None).as_deref(),
            Some("--use-openssl-ca")
        );
        assert!(resolve_node_options(Some("--use-openssl-ca".into())).is_none());
        let fuzz_state = DaemonState {
            pid: 42,
            proxy_url: "http://127.0.0.1:8080".to_owned(),
            ca_path: "/tmp/ca'quote.pem".to_owned(),
            bundle_path: "/tmp/bundle.pem".to_owned(),
        };
        for shell in [
            "zsh", "bash", "sh", "fish", "pwsh", "cmd", "nu", "elvish", "xonsh",
        ] {
            let exported = format_env_exports_with(&fuzz_state, shell, &|_| None);
            assert!(exported.contains("--use-openssl-ca"));
            let activated = format_activate_script("/tmp/vpg", shell);
            assert!(!activated.is_empty());
            let shims_act = format_shims_activate_script("/tmp/shims", shell);
            assert!(!shims_act.is_empty());
            let deactivated = format_deactivate_script(shell);
            assert!(deactivated.contains("HTTPS_PROXY"));
        }

        // detect_shell + to_msys_posix_path + json_escape
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "/bin/bash".into())),
            "bash"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "/usr/bin/fish".into())),
            "fish"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "/bin/zsh".into())),
            "zsh"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "/bin/sh".into())),
            "sh"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "pwsh.exe".into())),
            "pwsh"
        );
        assert_eq!(detect_shell(&|k| (k == "SHELL").then(|| "nu".into())), "nu");
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "elvish".into())),
            "elvish"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "xonsh".into())),
            "xonsh"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "cmd.exe".into())),
            "cmd"
        );
        assert_eq!(
            detect_shell(&|k| (k == "SHELL").then(|| "/bin/unknown".into())),
            "zsh"
        );
        assert_eq!(
            detect_shell(&|k| (k == "MSYSTEM").then(|| "MINGW64".into())),
            "bash"
        );
        assert_eq!(
            detect_shell(&|k| (k == "PSModulePath").then(|| "C:\\PS".into())),
            "pwsh"
        );
        assert_eq!(
            detect_shell(&|k| (k == "COMSPEC").then(|| "cmd.exe".into())),
            "cmd"
        );
        assert_eq!(detect_shell(&|_| None), "zsh");
        assert_eq!(
            to_msys_posix_path("C:\\Users\\me\\shims"),
            "/c/Users/me/shims"
        );
        assert_eq!(to_msys_posix_path("/usr/local/bin"), "/usr/local/bin");
        assert_eq!(
            format_shims_activate_script("C:\\Users\\me\\shims", "bash"),
            "export PATH='/c/Users/me/shims':\"$PATH\"\n"
        );
        assert_eq!(
            json_escape("a\"b\\c\n\r\t\x01"),
            "\"a\\\"b\\\\c\\n\\r\\t\\u0001\""
        );
        let env_json = format_env_json(&fuzz_state, &|_| None);
        let describe = format_describe_json();
        assert!(describe.starts_with('{') && describe.ends_with("}\n"));
        assert!(describe.contains("\"name\":\"vpg\""));
        assert!(describe.contains("\"commands\":["));
        assert!(describe.contains("\"shells\":["));
        assert!(env_json.contains("\"HTTPS_PROXY\":\"http://127.0.0.1:8080\""));
        let env_dotenv = format_env_dotenv(&fuzz_state, &|_| None);
        assert!(env_dotenv.contains("HTTPS_PROXY=\"http://127.0.0.1:8080\"\n"));
        for shell in ["zsh", "bash", "fish", "pwsh"] {
            assert!(!format_completion_script(shell).is_empty());
        }
        assert!(is_quiet(&["-q".into()], &|_| None));
        assert!(is_quiet(&["--quiet".into()], &|_| None));
        assert!(is_quiet(&[], &|k| (k == "VPG_QUIET").then(|| "1".into())));
        assert!(!is_quiet(&[], &|_| None));
        assert!(VPG_VERSION_TAG.starts_with("vpg-version:"));
        assert!(VPG_VERSION_TAG.ends_with('\n'));
    }

    #[test]
    fn covers_status_stop_reshim_and_data_dir() {
        let _ = data_dir();
        let _ = can_use_shared_daemon_with(&|k| env::var_os(k));
        let _ = resolve_real_binary("echo", Some(Path::new("/nonexistent/shim-dir")));

        let root = temp_dir("ops");
        assert_eq!(
            cmd_reshim(Path::new("/bin/echo"), &root.join("missing")).unwrap(),
            0
        );
        let shims = root.join("shims");
        fs::create_dir_all(&shims).unwrap();
        fs::write(shims.join("npm"), "old").unwrap();
        fs::write(shims.join("npm.vpg.old"), "stale").unwrap();
        fs::write(shims.join("npm.vpg.tmp"), "stale").unwrap();
        assert_eq!(cmd_reshim(Path::new("/bin/echo"), &shims).unwrap(), 1);
        assert!(!shims.join("npm.vpg.old").exists());
        assert!(!shims.join("npm.vpg.tmp").exists());
        assert!(
            fs::symlink_metadata(shims.join("npm"))
                .unwrap()
                .file_type()
                .is_symlink()
        );

        // Stopped status & stop
        let state_dir = root.join("state");
        fs::create_dir_all(&state_dir).unwrap();
        let active_only = |k: &str| (k == ACTIVE_ENV).then(|| "1".into());
        assert!(
            format_status_with(&state_dir, &active_only)
                .contains("daemon: stopped\nshell: activated\n")
        );
        cmd_stop(&state_dir).unwrap();

        // Live status & stop
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut sleeper = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        fs::write(
            state_dir.join(DAEMON_STATE_FILENAME),
            format!(
                "PID={}\nURL=http://127.0.0.1:{port}\nCA=/a\nBUNDLE=/b\n",
                sleeper.id()
            ),
        )
        .unwrap();
        let live_status = format_status_with(&state_dir, &active_only);
        assert!(live_status.contains("daemon: running"));
        assert!(live_status.contains("shell: stale (re-run vpg env)"));

        // replace_file_atomically: create new + replace existing
        let atomic_src = root.join("atomic-src");
        let atomic_dst = root.join("atomic-dst");
        fs::write(&atomic_src, b"v1").unwrap();
        replace_file_atomically(&atomic_src, &atomic_dst).unwrap();
        assert_eq!(fs::read(&atomic_dst).unwrap(), b"v1");
        fs::write(&atomic_src, b"v2").unwrap();
        replace_file_atomically(&atomic_src, &atomic_dst).unwrap();
        assert_eq!(fs::read(&atomic_dst).unwrap(), b"v2");
        let atomic_dir_dst = root.join("atomic-dir-dst");
        fs::create_dir_all(atomic_dir_dst.join("keep")).unwrap();
        fs::create_dir_all(atomic_dir_dst.with_extension("vpg.old").join("keep")).unwrap();
        assert!(replace_file_atomically(&atomic_src, &atomic_dir_dst).is_err());

        // format_doctor (live + stopped) and shell_activation_state
        let matching_env = |k: &str| -> Option<std::ffi::OsString> {
            match k {
                ACTIVE_ENV => Some("1".into()),
                "HTTPS_PROXY" => Some(format!("http://127.0.0.1:{port}").into()),
                "PATH" => Some(shims.as_os_str().to_os_string()),
                _ => None,
            }
        };
        let doc_live = format_doctor(&state_dir, &shims, &matching_env);
        assert!(doc_live.contains("daemon: running"));
        assert!(doc_live.contains("shell: activated"));
        assert!(
            format_doctor_json(&state_dir, &shims, &matching_env)
                .contains("\"status\":\"running\"")
        );
        let doc_stopped = format_doctor(&root.join("missing"), &shims, &|_| None);
        assert!(doc_stopped.contains("daemon: stopped"));
        assert!(doc_stopped.contains("hint: eval \"$(vpg activate zsh --shims)\""));
        let stale_env = |k: &str| (k == ACTIVE_ENV).then(|| "1".into());
        let doc_stale = format_doctor(&state_dir, &shims, &stale_env);
        assert!(doc_stale.contains("hint: eval \"$(vpg env zsh)\""));
        assert!(
            format_doctor_json(&root.join("missing"), &shims, &|_| None)
                .contains("\"status\":\"stopped\"")
        );
        cmd_stop(&state_dir).unwrap();
        let _ = sleeper.wait();
        // resolve_real_binary skipping a directory actually on PATH
        assert!(resolve_real_binary("echo", Some(Path::new("/usr/bin"))).is_some());

        // try_attach_or_spawn_daemon succeeding when spawned daemon writes daemon.state
        let spawn_dir = temp_dir("spawn");
        let fake_daemon = spawn_dir.join("fake-daemon.sh");
        fs::write(
            &fake_daemon,
            format!(
                "#!/bin/sh\nsleep 0.02\nprintf 'PID=1\\nURL=http://127.0.0.1:{port}\\nCA=/a\\nBUNDLE=/b\\n' > '{}/{}'\n",
                spawn_dir.display(),
                DAEMON_STATE_FILENAME
            ),
        )
        .unwrap();
        fs::set_permissions(&fake_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&spawn_dir, Some(&fake_daemon)).is_some());

        // try_attach_or_spawn_daemon timing out when spawned process stays alive without writing state
        let timeout_dir = temp_dir("timeout");
        let slow_daemon = timeout_dir.join("slow-daemon.sh");
        fs::write(&slow_daemon, "#!/bin/sh\nsleep 1\n").unwrap();
        fs::set_permissions(&slow_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&timeout_dir, Some(&slow_daemon)).is_none());
        let _ = fs::remove_dir_all(timeout_dir);

        drop(listener);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn dispatches_all_cli_and_shim_paths_in_process() {
        let root = temp_dir("dispatch");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        fs::write(
            root.join(DAEMON_STATE_FILENAME),
            format!("PID=99999999\nURL=http://127.0.0.1:{port}\nCA=/a\nBUNDLE=/b\n"),
        )
        .unwrap();

        let home_os = root.as_os_str().to_os_string();
        let live_env = |k: &str| -> Option<std::ffi::OsString> {
            match k {
                "VOWEN_PURL_GUARD_HOME" => Some(home_os.clone()),
                "NODE_OPTIONS" => Some("--inspect".into()),
                _ => None,
            }
        };
        let active_env = |k: &str| -> Option<std::ffi::OsString> {
            if k == ACTIVE_ENV {
                Some("1".into())
            } else {
                None
            }
        };
        let proxy_env = |k: &str| -> Option<std::ffi::OsString> {
            if k == "HTTPS_PROXY" {
                Some("http://127.0.0.1:9999".into())
            } else {
                None
            }
        };
        let empty_env = |_: &str| -> Option<std::ffi::OsString> { None };

        // data_dir_with + resolve_node_options + can_use_shared_daemon_with
        assert_eq!(
            data_dir_with(&|k| (k == "HOME").then(|| "/tmp/h".into())),
            PathBuf::from("/tmp/h/.vowen/purl-guard")
        );
        assert_eq!(
            data_dir_with(&|k| (k == "USERPROFILE").then(|| "/tmp/u".into())),
            PathBuf::from("/tmp/u/.vowen/purl-guard")
        );
        assert_eq!(
            data_dir_with(&empty_env),
            PathBuf::from(".vowen/purl-guard")
        );
        assert_eq!(resolve_node_options(Some("--use-openssl-ca".into())), None);
        assert!(!can_use_shared_daemon_with(&proxy_env));
        assert!(!can_use_shared_daemon_with(&|k| {
            (k == "SOCKET_ORG_SLUG").then(|| "acme".into())
        }));
        assert!(!can_use_shared_daemon_with(&|k| {
            (k == "SOCKET_CLI_ORG_SLUG").then(|| "acme".into())
        }));
        assert!(can_use_shared_daemon_with(&|k| {
            (k == "SOCKET_ORG_SLUG").then(|| "   ".into())
        }));

        let mut ran = Vec::new();
        let mut runner = |cmd: Command| -> Result<i32, Box<dyn Error>> {
            ran.push(cmd.get_program().to_string_lossy().into_owned());
            Ok(0)
        };
        let no_daemon = || None;
        let echo_daemon = || Some(PathBuf::from("/bin/echo"));
        assert!(active_env("OTHER").is_none());

        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["--help".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["--describe".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["exec".into(), "--".into(), "echo".into(), "hi".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            Some(0)
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["x".into(), "echo".into(), "hi".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            Some(0)
        );
        assert!(
            dispatch_with_runner("vpg", &["exec".into()], &empty_env, &no_daemon, &mut runner)
                .is_err()
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["status".into(), "--json".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["status".into(), "--json".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["doctor".into(), "--json".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["doctor".into(), "--json".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["env".into(), "--json".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner("vpg", &["env".into()], &live_env, &no_daemon, &mut runner)
                .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["env".into(), "--dotenv".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["completion".into(), "zsh".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["bin-paths".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["-q".into(), "stop".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["-q".into(), "reshim".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["--version".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["status".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["env".into(), "zsh".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert!(
            dispatch_with_runner(
                "vpg",
                &["env".into(), "zsh".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .is_err()
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["activate".into(), "zsh".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["reshim".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["doctor".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["which".into(), "echo".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert!(
            dispatch_with_runner(
                "vpg",
                &["which".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .is_err()
        );
        assert!(
            dispatch_with_runner(
                "vpg",
                &["which".into(), "vpg-nonexistent-tool".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .is_err()
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["deactivate".into(), "zsh".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["env".into(), "--unset".into(), "fish".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["activate".into(), "--shims".into(), "zsh".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["activate".into(), "--shims".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["deactivate".into()],
                &empty_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            None
        );

        // run_target_with: passthrough, warm attach, fallback, missing daemon
        assert_eq!(
            run_target_with("echo", &[], &[], &active_env, &no_daemon, &mut runner).unwrap(),
            0
        );
        assert_eq!(
            dispatch_with_runner(
                "vpg",
                &["--".into(), "echo".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            Some(0)
        );
        assert_eq!(
            dispatch_with_runner(
                "/tmp/shims/echo",
                &["hi".into()],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .unwrap(),
            Some(0)
        );
        let _ = dispatch_with_runner(
            "/tmp/shims/npm",
            &["--version".into()],
            &live_env,
            &no_daemon,
            &mut runner,
        );
        assert!(
            dispatch_with_runner(
                "/tmp/shims/vpg-nonexistent-shim-bin",
                &[],
                &live_env,
                &no_daemon,
                &mut runner
            )
            .is_err()
        );
        assert_eq!(
            dispatch_with_runner("vpg", &["stop".into()], &empty_env, &no_daemon, &mut runner)
                .unwrap(),
            None
        );
        assert!(
            dispatch_with_runner("vpg", &["stop".into()], &live_env, &no_daemon, &mut runner)
                .is_err()
        );
        assert_eq!(
            run_target_with(
                "echo",
                &[],
                &["--".into(), "echo".into()],
                &proxy_env,
                &echo_daemon,
                &mut runner
            )
            .unwrap(),
            0
        );
        assert!(run_target_with("echo", &[], &[], &proxy_env, &no_daemon, &mut runner).is_err());
        assert_eq!(
            dispatch_with_runner("vpg", &[], &empty_env, &echo_daemon, &mut runner).unwrap(),
            Some(0)
        );
        assert!(dispatch_with_runner("vpg", &[], &empty_env, &no_daemon, &mut runner).is_err());

        // resolve_daemon_exe, resolve_node_options(None), format_env_exports_with
        let _ = resolve_daemon_exe();
        assert_eq!(
            resolve_node_options(None).as_deref(),
            Some("--use-openssl-ca")
        );
        assert!(resolve_node_options(Some("--use-openssl-ca".into())).is_none());
        let daemon_state = DaemonState {
            pid: 1,
            proxy_url: "http://127.0.0.1:8080".to_owned(),
            ca_path: "/tmp/ca.pem".to_owned(),
            bundle_path: "/tmp/bundle.pem".to_owned(),
        };
        let env_with_node_opts = format_env_exports_with(&daemon_state, "zsh", &live_env);
        assert!(env_with_node_opts.contains("export NODE_OPTIONS='--inspect --use-openssl-ca'"));
        let env_without_node_opts = format_env_exports_with(&daemon_state, "zsh", &empty_env);
        assert!(env_without_node_opts.contains("export NODE_OPTIONS='--use-openssl-ca'"));

        // resolve_real_binary skipping a directory actually on PATH (direct + symlink)
        assert!(resolve_real_binary("echo", Some(Path::new("/usr/bin"))).is_some());
        let link_dir = root.join("usr-bin-link");
        let _ = std::os::unix::fs::symlink("/usr/bin", &link_dir);
        assert!(resolve_real_binary("echo", Some(&link_dir)).is_some());

        // try_attach_or_spawn_daemon succeeding when spawned daemon writes daemon.state
        let spawn_dir = temp_dir("spawn");
        let fake_daemon = spawn_dir.join("fake-daemon.sh");
        fs::write(
            &fake_daemon,
            format!(
                "#!/bin/sh\nsleep 0.02\nprintf 'PID=1\\nURL=http://127.0.0.1:{port}\\nCA=/a\\nBUNDLE=/b\\n' > '{}/{}'\n",
                spawn_dir.display(),
                DAEMON_STATE_FILENAME
            ),
        )
        .unwrap();
        fs::set_permissions(&fake_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&spawn_dir, Some(&fake_daemon)).is_some());

        // try_attach_or_spawn_daemon timing out when spawned process stays alive without writing state
        let timeout_dir = temp_dir("timeout");
        let slow_daemon = timeout_dir.join("slow-daemon.sh");
        fs::write(&slow_daemon, "#!/bin/sh\nsleep 1\n").unwrap();
        fs::set_permissions(&slow_daemon, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(try_attach_or_spawn_daemon(&timeout_dir, Some(&slow_daemon)).is_none());
        let _ = fs::remove_dir_all(timeout_dir);

        drop(listener);
        let _ = fs::remove_dir_all(root);
    }
}
