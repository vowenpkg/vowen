#![forbid(unsafe_code)]
//! Parallel zero-dependency multi-pattern repository pre-scanner for Vowen checks.
//! Reads each tracked file once across all CPU cores and emits `<ruleId>\t<relPath>`
//! for every rule whose literal trigger needle(s) match the file bytes.

use std::env;
use std::fs::File;
use std::io::{self, BufRead, BufWriter, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

const MAX_SCAN_BYTES: u64 = 8 * 1024 * 1024;
const BATCH_SIZE: usize = 64;

struct Rule {
    id: String,
    case_insensitive: bool,
    needles: Vec<Vec<u8>>,
}

#[inline]
fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    let nlen = needle.len();
    if nlen == 0 {
        return true;
    }
    if nlen > haystack.len() {
        return false;
    }
    let first = needle[0];
    let last_idx = nlen - 1;
    let last = needle[last_idx];
    let limit = haystack.len() - nlen;
    let mut i = 0;
    while i <= limit {
        let rest = &haystack[i..=limit];
        if let Some(pos) = rest.iter().position(|&b| b == first) {
            let idx = i + pos;
            if haystack[idx + last_idx] == last
                && &haystack[idx..idx + nlen] == needle
            {
                return true;
            }
            i = idx + 1;
        } else {
            return false;
        }
    }
    false
}

#[inline]
fn contains_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> bool {
    let nlen = needle_lower.len();
    if nlen == 0 {
        return true;
    }
    if nlen > haystack.len() {
        return false;
    }
    let first_lo = needle_lower[0];
    let is_alpha = first_lo.is_ascii_lowercase();
    let last_idx = nlen - 1;
    let last_lo = needle_lower[last_idx];
    let limit = haystack.len() - nlen;
    let mut i = 0;
    while i <= limit {
        let rest = &haystack[i..=limit];
        let found = if is_alpha {
            rest.iter().position(|&b| (b | 0x20) == first_lo)
        } else {
            rest.iter().position(|&b| b == first_lo)
        };
        if let Some(pos) = found {
            let idx = i + pos;
            if (haystack[idx + last_idx] | 0x20) == (last_lo | 0x20)
                && haystack[idx..idx + nlen].eq_ignore_ascii_case(needle_lower)
            {
                return true;
            }
            i = idx + 1;
        } else {
            return false;
        }
    }
    false
}

fn rule_matches(rule: &Rule, data: &[u8]) -> bool {
    for needle in &rule.needles {
        let hit = if rule.case_insensitive {
            contains_ascii_ci(data, needle)
        } else {
            contains_bytes(data, needle)
        };
        if hit {
            return true;
        }
    }
    false
}

fn decode_hex(s: &str) -> Option<Vec<u8>> {
    let bytes = s.as_bytes();
    if bytes.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16)?;
        let lo = (bytes[i + 1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
        i += 2;
    }
    Some(out)
}

fn parse_stdin() -> io::Result<(Vec<Rule>, Vec<String>)> {
    let stdin = io::stdin();
    let mut rules = Vec::new();
    let mut paths = Vec::new();
    let mut in_paths = false;
    for line_res in stdin.lock().lines() {
        let line = line_res?;
        if !in_paths {
            if line == "---" {
                in_paths = true;
                continue;
            }
            let mut parts = line.split('\t');
            let kind = match parts.next() {
                Some(k) => k,
                None => continue,
            };
            let id = match parts.next() {
                Some(s) if !s.is_empty() => s.to_string(),
                _ => continue,
            };
            let ci = kind == "I";
            let is_hex = kind == "X";
            let needles: Vec<Vec<u8>> = parts
                .filter(|p| !p.is_empty())
                .filter_map(|p| {
                    if is_hex {
                        decode_hex(p)
                    } else if ci {
                        Some(p.to_ascii_lowercase().into_bytes())
                    } else {
                        Some(p.as_bytes().to_vec())
                    }
                })
                .collect();
            if !needles.is_empty() {
                rules.push(Rule {
                    id,
                    case_insensitive: ci,
                    needles,
                });
            }
        } else if !line.is_empty() {
            paths.push(line);
        }
    }
    Ok((rules, paths))
}

fn scan_batch(
    root: &PathBuf,
    rules: &[Rule],
    paths: &[String],
    cursor: &AtomicUsize,
) -> Vec<(usize, usize)> {
    let mut hits = Vec::new();
    let mut buf = Vec::with_capacity(64 * 1024);
    let total = paths.len();
    loop {
        let start = cursor.fetch_add(BATCH_SIZE, Ordering::Relaxed);
        if start >= total {
            break;
        }
        let end = (start + BATCH_SIZE).min(total);
        for (idx, rel) in paths[start..end].iter().enumerate() {
            let file_idx = start + idx;
            let full = root.join(rel);
            let mut file = match File::open(&full) {
                Ok(f) => f,
                Err(_) => continue,
            };
            let meta = match file.metadata() {
                Ok(m) if m.is_file() => m,
                _ => continue,
            };
            if meta.len() > MAX_SCAN_BYTES {
                for r_idx in 0..rules.len() {
                    hits.push((r_idx, file_idx));
                }
                continue;
            }
            buf.clear();
            if file.read_to_end(&mut buf).is_err() {
                continue;
            }
            for (r_idx, rule) in rules.iter().enumerate() {
                if rule_matches(rule, &buf) {
                    hits.push((r_idx, file_idx));
                }
            }
        }
    }
    hits
}

fn main() -> io::Result<()> {
    let root = match env::args_os().nth(1) {
        Some(arg) => PathBuf::from(arg),
        None => env::current_dir()?,
    };
    let (rules, paths) = parse_stdin()?;
    if rules.is_empty() || paths.is_empty() {
        return Ok(());
    }
    let threads = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(12)
        .min((paths.len() + BATCH_SIZE - 1) / BATCH_SIZE)
        .max(1);
    let cursor = AtomicUsize::new(0);
    let per_thread: Vec<Vec<(usize, usize)>> = thread::scope(|scope| {
        let mut handles = Vec::with_capacity(threads);
        for _ in 0..threads {
            handles.push(scope.spawn(|| scan_batch(&root, &rules, &paths, &cursor)));
        }
        handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
    });
    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    for batch in per_thread {
        for (r_idx, f_idx) in batch {
            out.write_all(rules[r_idx].id.as_bytes())?;
            out.write_all(b"\t")?;
            out.write_all(paths[f_idx].as_bytes())?;
            out.write_all(b"\n")?;
        }
    }
    out.flush()
}
