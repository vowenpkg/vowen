#![forbid(unsafe_code)]
//! Zero-dependency native Rust thin client for Vowen's persistent check daemon
//! (`vowen-checkd`). Connects directly to `.cache/vowen/checkd.sock`, avoiding
//! Node.js startup overhead (~130 ms) so warm daemon checks complete in ~2-5 ms.
//! Falls back transparently to `node .vowen/scripts/check.mts` when the daemon
//! is unavailable or when non-daemon flags (`--fix`, `--release`, `--no-daemon`,
//! `--help`, `--describe`) are passed.

use std::env;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

#[cfg(unix)]
use std::io::{BufRead, BufReader};
#[cfg(unix)]
use std::os::unix::net::UnixStream;

fn find_repo_root(start: &Path) -> PathBuf {
    let mut cur = start.to_path_buf();
    loop {
        if cur.join(".vowen/scripts/check.mts").is_file() {
            return cur;
        }
        if !cur.pop() {
            return start.to_path_buf();
        }
    }
}

fn should_bypass_daemon(args: &[String]) -> bool {
    if env::var_os("CI").is_some()
        || env::var_os("VOWEN_CHECK_NO_DAEMON").map(|v| v == "1").unwrap_or(false)
        || env::var_os("VOWEN_CHECK_RELEASE").map(|v| v == "1").unwrap_or(false)
    {
        return true;
    }
    args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--fix"
                | "--release"
                | "--no-daemon"
                | "--help"
                | "-h"
                | "--describe"
                | "--watch"
        )
    })
}

fn push_json_escaped(out: &mut String, text: &str) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let code = c as u32;
                let hex = b"0123456789abcdef";
                out.push_str("\\u00");
                out.push(hex[((code >> 4) & 0xf) as usize] as char);
                out.push(hex[(code & 0xf) as usize] as char);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(unix)]
fn build_request_line(args: &[String]) -> String {
    let no_cache = env::var_os("VOWEN_NO_CACHE")
        .map(|v| v == "1")
        .unwrap_or(false)
        || args.iter().any(|a| a == "--no-cache");
    let (verb, forward) = match args.first().map(|s| s.as_str()) {
        Some("hook") => (Some("hook"), &args[1..]),
        Some("scoped") => (Some("scoped"), &args[1..]),
        _ => (None, args),
    };
    let mut out = String::with_capacity(128);
    out.push('{');
    if let Some(v) = verb {
        out.push_str("\"verb\":");
        push_json_escaped(&mut out, v);
        out.push(',');
    }
    out.push_str("\"argv\":[");
    for (idx, arg) in forward.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        push_json_escaped(&mut out, arg);
    }
    out.push_str("],\"noCache\":");
    out.push_str(if no_cache { "true" } else { "false" });
    out.push_str("}\n");
    out
}

#[cfg(unix)]
fn parse_hex4(bytes: &[u8], start: usize) -> Option<u32> {
    if start + 4 > bytes.len() {
        return None;
    }
    let mut val: u32 = 0;
    for &b in &bytes[start..start + 4] {
        let d = (b as char).to_digit(16)?;
        val = (val << 4) | d;
    }
    Some(val)
}

#[cfg(unix)]
fn parse_json_string(bytes: &[u8], mut i: usize) -> Option<(String, usize)> {
    if bytes.get(i) != Some(&b'"') {
        return None;
    }
    i += 1;
    let mut out = String::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            return Some((out, i + 1));
        }
        if b == b'\\' {
            i += 1;
            let esc = *bytes.get(i)?;
            match esc {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'/' => out.push('/'),
                b'b' => out.push('\u{0008}'),
                b'f' => out.push('\u{000c}'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'u' => {
                    let cp = parse_hex4(bytes, i + 1)?;
                    i += 4;
                    if (0xD800..=0xDBFF).contains(&cp)
                        && bytes.get(i + 1) == Some(&b'\\')
                        && bytes.get(i + 2) == Some(&b'u')
                    {
                        if let Some(low) = parse_hex4(bytes, i + 3) {
                            if (0xDC00..=0xDFFF).contains(&low) {
                                i += 6;
                                let combined = 0x10000
                                    + (((cp - 0xD800) << 10) | (low - 0xDC00));
                                if let Some(ch) = char::from_u32(combined) {
                                    out.push(ch);
                                }
                                i += 1;
                                continue;
                            }
                        }
                    }
                    if let Some(ch) = char::from_u32(cp) {
                        out.push(ch);
                    }
                }
                other => out.push(other as char),
            }
            i += 1;
            continue;
        }
        if b < 0x80 {
            out.push(b as char);
            i += 1;
        } else {
            let rest = std::str::from_utf8(&bytes[i..]).ok()?;
            let ch = rest.chars().next()?;
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    None
}

#[cfg(unix)]
fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

#[cfg(unix)]
fn parse_daemon_response(line: &str) -> Option<(i32, String, String)> {
    let bytes = line.as_bytes();
    let mut i = skip_ws(bytes, 0);
    if bytes.get(i) != Some(&b'{') {
        return None;
    }
    i += 1;
    let mut exit_code: i32 = 1;
    let mut stdout_val = String::new();
    let mut stderr_val = String::new();
    while i < bytes.len() {
        i = skip_ws(bytes, i);
        if bytes.get(i) == Some(&b'}') {
            return Some((exit_code, stdout_val, stderr_val));
        }
        let (key, next_i) = parse_json_string(bytes, i)?;
        i = skip_ws(bytes, next_i);
        if bytes.get(i) != Some(&b':') {
            return None;
        }
        i = skip_ws(bytes, i + 1);
        match key.as_str() {
            "stdout" => {
                let (val, end) = parse_json_string(bytes, i)?;
                stdout_val = val;
                i = end;
            }
            "stderr" => {
                let (val, end) = parse_json_string(bytes, i)?;
                stderr_val = val;
                i = end;
            }
            "exitCode" => {
                let start = i;
                if bytes.get(i) == Some(&b'-') {
                    i += 1;
                }
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                let num_str = std::str::from_utf8(&bytes[start..i]).ok()?;
                exit_code = num_str.parse::<i32>().ok()?;
            }
            _ => {
                if bytes.get(i) == Some(&b'"') {
                    let (_, end) = parse_json_string(bytes, i)?;
                    i = end;
                } else {
                    while i < bytes.len() && bytes[i] != b',' && bytes[i] != b'}' {
                        i += 1;
                    }
                }
            }
        }
        i = skip_ws(bytes, i);
        if bytes.get(i) == Some(&b',') {
            i += 1;
        }
    }
    None
}

#[cfg(unix)]
fn try_daemon(sock_path: &Path, args: &[String]) -> Option<i32> {
    let mut stream = UnixStream::connect(sock_path).ok()?;
    let req = build_request_line(args);
    stream.write_all(req.as_bytes()).ok()?;
    stream.flush().ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    let n = reader.read_line(&mut line).ok()?;
    if n == 0 {
        return None;
    }
    let (exit_code, out, err) = parse_daemon_response(&line)?;
    if !out.is_empty() {
        let mut handle = io::stdout().lock();
        let _ = handle.write_all(out.as_bytes());
        let _ = handle.flush();
    }
    if !err.is_empty() {
        let mut handle = io::stderr().lock();
        let _ = handle.write_all(err.as_bytes());
        let _ = handle.flush();
    }
    Some(exit_code)
}

#[cfg(not(unix))]
fn try_daemon(_sock_path: &Path, _args: &[String]) -> Option<i32> {
    None
}

fn fallback_node(repo_root: &Path, args: &[String]) -> ExitCode {
    let (script, forward_args): (PathBuf, &[String]) = match args.first().map(|s| s.as_str()) {
        Some("hook") => {
            let bundle = repo_root.join("packages/check/codify/dist/codify-hook.generated.mjs");
            if bundle.is_file() {
                (bundle, &args[1..])
            } else {
                (repo_root.join(".vowen/scripts/check.mts"), args)
            }
        }
        Some("scoped") => {
            let bundle = repo_root.join("packages/check/codify/dist/codify-scoped.generated.mjs");
            if bundle.is_file() {
                (bundle, &args[1..])
            } else {
                (repo_root.join(".vowen/scripts/check.mts"), args)
            }
        }
        _ => (repo_root.join(".vowen/scripts/check.mts"), args),
    };
    let status = Command::new("node")
        .arg(script)
        .args(forward_args)
        .current_dir(repo_root)
        .status();
    match status {
        Ok(s) => ExitCode::from(s.code().unwrap_or(1).clamp(0, 255) as u8),
        Err(err) => {
            let mut stderr = io::stderr().lock();
            let _ = writeln!(stderr, "[vowen-check-ctl] failed to launch node: {err}");
            ExitCode::from(1)
        }
    }
}

fn main() -> ExitCode {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    let mut no_fallback = false;
    let mut explicit_socket: Option<PathBuf> = None;
    let mut forward_args: Vec<String> = Vec::with_capacity(raw_args.len());
    let mut idx = 0;
    while idx < raw_args.len() {
        let arg = &raw_args[idx];
        if arg == "--no-fallback" {
            no_fallback = true;
            idx += 1;
            continue;
        }
        if arg == "--socket" && idx + 1 < raw_args.len() {
            explicit_socket = Some(PathBuf::from(&raw_args[idx + 1]));
            idx += 2;
            continue;
        }
        forward_args.push(arg.clone());
        idx += 1;
    }

    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let repo_root = find_repo_root(&cwd);
    let sock_path = explicit_socket
        .or_else(|| env::var_os("VOWEN_CHECK_DAEMON_SOCKET").map(PathBuf::from))
        .unwrap_or_else(|| repo_root.join(".cache/vowen/checkd.sock"));

    if !should_bypass_daemon(&forward_args) {
        if let Some(code) = try_daemon(&sock_path, &forward_args) {
            return ExitCode::from(code.clamp(0, 255) as u8);
        }
    }

    if no_fallback {
        return ExitCode::from(75);
    }
    fallback_node(&repo_root, &forward_args)
}
