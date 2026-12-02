/**
 * @file Shared substrate for the zero-dep from-scratch bootstrap
 *   (tools.mjs + lib/install-<tool>.mjs). Runs on SYSTEM Node BEFORE
 *   node_modules / pnpm exist, so it imports only `node:` builtins + sibling
 *   `.mjs`. Exports the dir layout + the tiny
 *   helpers (jq / installTool / detectPlatform / log / warn) every per-tool
 *   installer shares, so each installer is its own module under the 500-line
 *   cap and `local == CI`, the composite action runs the same code.
 *   Path anchor: constants derive from THIS module's own location
 *   (setup/lib/bootstrap-common.mjs → setupDir = its parent), so they stay
 *   correct no matter which installer imports them.
 */

// Runs before node_modules exists, so the lib spawn wrapper isn't importable;
// sync child_process is the only option (same constraint as
// lib/install-tool.mjs).
// oxlint-disable-next-line vowen/prefer-async-spawn -- pre-pnpm bootstrap
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// This file lives in setup/lib/; the setup dir (holding external-tools.json +
// the CLI leaf scripts) is one up.
export const LIB = __dirname
export const SETUP_DIR = path.dirname(__dirname)
export const TOOLS_FILE = path.join(SETUP_DIR, 'external-tools.json')

// Walk up from a start dir to the nearest package.json = the repo root the
// bootstrap seeds node_modules into. This walk has no package dependencies.
export function findRepoRoot(from) {
  let dir = from
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) {
      return dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      return from
    }
    dir = parent
  }
}

// _vowen tool layout: BIN_DIR is the single PATH entry for flat handles;
// RACK_DIR contains binaries under rack/<tool>/<version>/….
export const VOWEN_HOME = path.join(os.homedir(), '.vowen')
export const VOWEN_DIR = path.join(VOWEN_HOME, '_vowen')
export const RACK_DIR = path.join(VOWEN_DIR, 'rack')
export const BIN_DIR = path.join(VOWEN_DIR, 'bin')
export const PNPM_DIR = path.join(RACK_DIR, 'pnpm')
export const REPO_ROOT = findRepoRoot(__dirname)
export const WORKSPACE_FILE = path.join(REPO_ROOT, 'pnpm-workspace.yaml')

export function log(msg) {
  // Bootstrap runs before node_modules is installed.
  // oxlint-disable-next-line vowen/no-console-prefer-logger -- pre-pnpm
  console.log(msg)
}

export function warn(msg) {
  // Bootstrap runs before node_modules is installed.
  // oxlint-disable-next-line vowen/no-console-prefer-logger -- pre-pnpm
  console.error(msg)
}

// Run `node <script> <args...>` and return trimmed stdout, or undefined when
// the script exits non-zero, the lib helpers exit non-zero on missing values.
export function nodeOut(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
  })
  if (r.status !== 0) {
    return undefined
  }
  return typeof r.stdout === 'string' ? r.stdout.trim() : undefined
}

export function resolveLibHelper(stem, dir = LIB) {
  const mtsPath = path.join(dir, `${stem}.mts`)
  if (existsSync(mtsPath)) {
    return mtsPath
  }
  return path.join(dir, `${stem}.mjs`)
}

// Read a tool's value from external-tools.json via the canonical lib/jq helper
// (the exact path the CI action uses), so local + CI read identically.
// The data lives under the top-level `tools` map ({ tools: { <name>: … } }), so
// callers pass tool-relative keys (`jq('pnpm', 'version')`) and the `tools`
// root is prepended here — the one place that knows the container shape.
export function jq(...keys) {
  return nodeOut(resolveLibHelper('jq'), [TOOLS_FILE, 'tools', ...keys])
}

// Canonical platform string via lib/platform (musl-aware), matching CI.
export function detectPlatform() {
  const p = nodeOut(resolveLibHelper('platform'), [])
  if (!p) {
    warn('× could not detect platform (lib/platform failed)')
    process.exit(1)
  }
  return p
}

// Download + SRI-verify + extract via the canonical lib/install-tool helper.
export function installTool(url, integrity, destDir, binName) {
  const args = [url, integrity, destDir]
  if (binName) {
    args.push(binName)
  }
  const r = spawnSync(
    process.execPath,
    [resolveLibHelper('install-tool'), ...args],
    { stdio: 'inherit' },
  )
  return r.status === 0
}

// Compare two dotted version strings (`X.Y.Z`) numerically. Dep-free (semver
// isn't on disk in the bootstrap): split on `.`, drop any pre-release/build
// suffix on the patch field, compare segment-by-segment. Returns <0 / 0 / >0
// like a sort comparator. Missing segments count as 0 (`1.2` == `1.2.0`).
export function compareVersions(a, b) {
  const segs = v =>
    String(v)
      .trim()
      .split('.')
      .map(s => Number.parseInt(s, 10) || 0)
  const av = segs(a)
  const bv = segs(b)
  const length = Math.max(av.length, bv.length)
  for (let i = 0; i < length; i += 1) {
    const d = (av[i] ?? 0) - (bv[i] ?? 0)
    if (d !== 0) {
      return d < 0 ? -1 : 1
    }
  }
  return 0
}

// Find the absolute path of the vowen-RACKED binary for a shimmed tool, at the
// version pinned in external-tools.json (pnpm reads engines/the pnpm pin via
// install-pnpm's PNPM_DIR). Returns '' for a tool the vowen does not rack, or
// when the racked binary isn't present on disk yet. Reuses the SAME rack-dir
// layout the per-tool installers write (uv → rack/uv/<ver>/<assetStem>/uv;
// npm → rack/npm/<ver>/package/bin/npm-cli.js; pnpm → PNPM_DIR/pnpm), so the
// path is never re-invented — drift here would diverge from the installer and
// is a bug.
export function rackedBinFor(cmd) {
  if (cmd === 'pnpm') {
    const pnpmBin = path.join(PNPM_DIR, IS_WINDOWS ? 'pnpm.exe' : 'pnpm')
    return existsSync(pnpmBin) ? pnpmBin : ''
  }
  if (cmd === 'npm') {
    const version = jq('npm', 'version')
    if (!version) {
      return ''
    }
    // npm-cli.js (shebang-executable), NOT the sibling `bin/npm` shell
    // wrapper: since npm 12 that wrapper resolves npm-prefix.js against the
    // NODE install prefix ("Could not determine Node.js install directory"
    // when npm isn't installed there), which a racked copy never is.
    const npmBin = path.join(
      RACK_DIR,
      'npm',
      version,
      'package',
      'bin',
      'npm-cli.js',
    )
    return existsSync(npmBin) ? npmBin : ''
  }
  if (cmd === 'uv') {
    const version = jq('uv', 'version')
    if (!version) {
      return ''
    }
    const verDir = path.join(RACK_DIR, 'uv', version)
    if (!existsSync(verDir)) {
      return ''
    }
    // uv archives wrap the binary in an asset-stem subdir (e.g.
    // `uv-aarch64-apple-darwin/uv`); install-uv.mjs derives that stem from the
    // platform asset. Locate it without re-deriving the asset name: the version
    // dir holds exactly that one subdir.
    const direct = path.join(verDir, 'uv')
    if (existsSync(direct)) {
      return direct
    }
    let entries
    try {
      entries = readdirSync(verDir)
    } catch {
      return ''
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const candidate = path.join(verDir, entries[i], 'uv')
      if (existsSync(candidate)) {
        return candidate
      }
    }
    return ''
  }
  return ''
}

// True on Windows hosts. Shims become `<name>.cmd` batch wrappers (resolved via
// PATHEXT) and the bare-PATH probe uses `where` instead of the POSIX `command -v`.
export const IS_WINDOWS = process.platform === 'win32'

// Write a PATH shim that forwards to a target binary (or `node <entry>`),
// cross-platform, the cmd-shim trio npm uses. A bare POSIX-sh script at
// `<binDir>/<name>` is ALWAYS written — it is the only form on Unix and the form
// Git-Bash / MSYS use on Windows (they search PATH by exact name and ignore
// PATHEXT). On Windows a `<binDir>/<name>.cmd` is added too, which cmd.exe and
// PowerShell resolve for a bare `<name>` via PATHEXT. Pass `exec` for a binary or
// `node` for a `node <entry>` launch; `env` sets vars before the exec in each
// shell's own syntax. Returns the bare shim path.
export function writeShim(binDir, name, config) {
  const cfg = { __proto__: null, ...config }
  mkdirSync(binDir, { recursive: true })
  const env = cfg.env ?? {}
  const keys = Object.keys(env).toSorted()
  const argv0 = cfg.node ? `node "${cfg.node}"` : `"${cfg.exec}"`
  const shPath = path.join(binDir, name)
  const exports = keys.map(k => `export ${k}="${env[k]}"\n`).join('')
  writeFileSync(shPath, `#!/bin/bash\n${exports}exec ${argv0} "$@"\n`)
  chmodSync(shPath, 0o755)
  if (IS_WINDOWS) {
    const sets = keys.map(k => `set "${k}=${env[k]}"\r\n`).join('')
    writeFileSync(
      path.join(binDir, `${name}.cmd`),
      `@echo off\r\n${sets}${argv0} %*\r\n`,
    )
  }
  return shPath
}

// Mirrors the `which` package's isexe check (the dep-free bootstrap can't import
// it): a real file, plus an execute bit on POSIX. On Windows PATHEXT membership
// is the executability signal, so existence as a file suffices.
function isExecutable(filePath) {
  let st
  try {
    st = statSync(filePath)
  } catch {
    return false
  }
  return st.isFile() && (IS_WINDOWS || (st.mode & 0o111) !== 0)
}

// Rust tooling is driven by the rustup PROXY at $CARGO_HOME/bin (default
// ~/.cargo/bin): each proxy reads rust-toolchain.toml and dispatches to the
// pinned toolchain's compiler. A standalone Homebrew, or system, `cargo`
// earlier on PATH bundles its OWN rustc and IGNORES the toolchain file, so
// wrapping it builds every Rust repo with the wrong compiler — observed:
// Homebrew rustc 1.95.0 shadowing a nightly-pinned repo, so `cargo` under the
// shim rejected the crate ("rustc 1.95.0 is not supported"). Only `cargo` is
// shimmed today, but the set covers the other rustup proxies defensively.
const RUSTUP_PROXIED = new Set(['cargo', 'rustc', 'rustdoc', 'rustfmt'])

// The $CARGO_HOME/bin/<cmd> rustup proxy for a rust command, or '' when the
// command isn't rustup-driven / the proxy is absent or is itself a PURL Guard
// shim. Preferred over the bare-PATH walk so a Homebrew cargo can't shadow the
// toolchain-aware proxy.
export function rustupProxyFor(cmd) {
  if (!RUSTUP_PROXIED.has(cmd)) {
    return ''
  }
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo')
  const proxy = path.join(cargoHome, 'bin', IS_WINDOWS ? `${cmd}.exe` : cmd)
  return isExecutable(proxy) && !isPurlGuardShim(proxy) ? proxy : ''
}

// Resolve a command's real path. For a vowen-RACKED tool (uv / pnpm / npm),
// return the PINNED racked binary's absolute path — so the PURL Guard shim wraps the
// pinned version and a stray Homebrew/corepack copy that wins bare-PATH
// resolution can NEVER shadow it (the bug path-tools-are-at-pinned-version
// guards). For a rustup-driven tool (cargo), return the $CARGO_HOME/bin proxy
// so rust-toolchain.toml is honored. For any other tool, fall back to a
// bare-PATH `command -v` lookup with the bin (shim) dir stripped, so we wrap
// the ACTUAL tool, not our own shim. Returns '' when not found.
export function resolveReal(cmd) {
  const racked = rackedBinFor(cmd)
  if (racked || cmd === 'pnpm') {
    return racked
  }
  const rustup = rustupProxyFor(cmd)
  if (rustup) {
    return rustup
  }
  // Walk PATH for an executable named `cmd`, honoring Windows PATHEXT, with
  // our own BIN_DIR stripped so we resolve the real tool, not our shim.
  // Shell-free — no subprocess, no injection surface, no DEP0190. First match
  // wins.
  const dirs = process.env.PATH.split(path.delimiter).filter(
    d => d && d !== BIN_DIR,
  )
  const exts = IS_WINDOWS
    ? [
        '',
        ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .filter(Boolean),
      ]
    : ['']
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    for (let j = 0, { length: extLen } = exts; j < extLen; j += 1) {
      const candidate = path.join(dirs[i], `${cmd}${exts[j]}`)
      // Skip candidates that are themselves PURL Guard shims (including one
      // left earlier on PATH), or wrapping another shim would create a loop.
      if (isExecutable(candidate) && !isPurlGuardShim(candidate)) {
        return candidate
      }
    }
  }
  return ''
}

// Detect a generated PURL Guard shim so PATH discovery cannot wrap one shim
// inside another and recurse back into itself.
export function isPurlGuardShim(filePath) {
  try {
    // Shims are tiny bash files; anything larger is a real binary and is
    // skipped without reading its content.
    if (statSync(filePath).size > 8192) {
      return false
    }
    const text = readFileSync(filePath, 'utf8')
    return text.includes('VOWEN_PURL_GUARD_ACTIVE_')
  } catch {
    return false
  }
}
