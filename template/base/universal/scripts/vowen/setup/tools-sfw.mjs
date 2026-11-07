/**
 * @file Sfw flavor + shim helpers for the dep-free tools.mjs bootstrap.
 *   Split out to keep tools.mjs under the file-size cap. Dep-free (system
 *   Node + `node:` builtins only) for the same reason as its caller: it runs
 *   before `@fleet/lib` / node_modules exist.
 */

// Runs before node_modules exists, so the lib spawn wrapper isn't importable;
// sync child_process is the only option.
// oxlint-disable-next-line keel/prefer-async-spawn -- pre-pnpm bootstrap
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { BIN_DIR, IS_WINDOWS, jq } from './lib/bootstrap-common.mjs'

const KEEL_CREDENTIAL_BRIDGE = fileURLToPath(
  new URL('./keel-token-presence.generated.mjs', import.meta.url),
)
const TLS_TRUST_INPUTS_SOURCE = fileURLToPath(
  new URL('./tls-trust-inputs.mts', import.meta.url),
)
const TLS_TRUST_PATHS_SOURCE = fileURLToPath(
  new URL('../paths/tls-trust.mts', import.meta.url),
)
let TLS_TRUST_INPUTS_HELPER = TLS_TRUST_INPUTS_SOURCE

export function installKeelCredentialBridge(options = {}) {
  const binDir = options.binDir ?? BIN_DIR
  const source = options.source ?? KEEL_CREDENTIAL_BRIDGE
  const destination = path.join(binDir, 'keel-token-presence.generated.mjs')
  mkdirSync(binDir, { recursive: true })
  const staging = mkdtempSync(path.join(binDir, '.vowen-credential-'))
  try {
    const staged = path.join(staging, path.basename(destination))
    copyFileSync(source, staged)
    chmodSync(staged, 0o600)
    renameSync(staged, destination)
  } finally {
    // oxlint-disable-next-line keel/prefer-safe-delete -- dep-0 bootstrap
    rmSync(staging, { recursive: true, force: true })
  }
  return { __proto__: null, bridge: destination, node: process.execPath }
}

export function installTlsTrustInputsHelper(options = {}) {
  const binDir = options.binDir ?? BIN_DIR
  const source = options.source ?? TLS_TRUST_INPUTS_SOURCE
  const pathsSource = options.pathsSource ?? TLS_TRUST_PATHS_SOURCE
  const destination = path.join(binDir, 'tls-trust-inputs.mts')
  const pathsDestination = path.join(
    path.dirname(binDir),
    'paths',
    'tls-trust.mts',
  )
  mkdirSync(binDir, { recursive: true })
  const staging = mkdtempSync(path.join(binDir, '.tls-trust-inputs-'))
  try {
    const staged = path.join(staging, path.basename(destination))
    const stagedPaths = path.join(staging, 'paths', 'tls-trust.mts')
    mkdirSync(path.dirname(stagedPaths), { recursive: true })
    copyFileSync(source, staged)
    copyFileSync(pathsSource, stagedPaths)
    chmodSync(staged, 0o600)
    chmodSync(stagedPaths, 0o600)
    mkdirSync(path.dirname(pathsDestination), { recursive: true })
    renameSync(stagedPaths, pathsDestination)
    renameSync(staged, destination)
  } finally {
    // oxlint-disable-next-line keel/prefer-safe-delete -- dep-0 bootstrap
    rmSync(staging, { recursive: true, force: true })
  }
  TLS_TRUST_INPUTS_HELPER = destination
  return destination
}

export function hasKeelToken() {
  const tokenAccount = 'KEEL_API_TOKEN'
  // keel-api-token-getter: allow direct-env -- the credential helper is not available before pnpm setup.
  const token = process.env[tokenAccount]
  // keel-api-token-getter: allow direct-env
  // keel-api-token-env: bootstrap -- preserve the supported environment alias.
  const key = process.env.KEEL_API_KEY
  if (isKeelTokenPresenceValue(token) || isKeelTokenPresenceValue(key)) {
    return true
  }
  const result = spawnSync(process.execPath, [KEEL_CREDENTIAL_BRIDGE], {
    stdio: 'ignore',
    timeout: 15_000,
  })
  return result.status === 0
}

function isKeelTokenPresenceValue(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value)
}

// The shim command set, by flavor. Mirrors the CI action's SFW_IS_ENTERPRISE
// branch: free wraps the 7 common managers; enterprise adds gem/bundler/nuget
// (+ go on Linux only — go wrapper mode is Linux-only upstream).
export function shimCommands(enterprise) {
  const base = ['npm', 'yarn', 'pnpm', 'pip', 'pip3', 'uv', 'cargo']
  if (!enterprise) {
    return base
  }
  const extra = ['gem', 'bundler', 'nuget']
  if (process.platform === 'linux') {
    extra.push('go')
  }
  return [...base, ...extra]
}

// The persistent Keel Firewall CA env pair, as shell fragments. sfw mints a
// throwaway CA per invocation unless SFW_CA_CERT_PATH + SFW_CA_KEY_PATH both
// point at existing files — and a throwaway CA can never live in an OS trust
// store, so every client with its own TLS stack (pnpm's Rust tarball fetcher,
// cargo, uv, go, git) fails UnknownIssuer on a fresh download. The guard is
// evaluated by the SHELL at run time, so one generated wrapper is correct both
// before and after `pnpm run setup:sfw-ca` creates the pair.
//
// LOCKSTEP: byte-identical to `sfwCaPosixExportLines()` /
// `sfwCaWindowsExportLines()` in `.claude/hooks/vowen/_shared/sfw-ca.mts`,
// enforced by `scripts/vowen/check/sfw-ca-env-is-wired.mts`. Inlined rather
// than imported because this file is dep-0 bootstrap: it runs on the system
// Node before node_modules exists, so it cannot import a `.mts`.
const SFW_CA_HOME_RELATIVE_DIR = '.vowen/sfw'
const SFW_CA_POSIX_CERT = `$HOME/${SFW_CA_HOME_RELATIVE_DIR}/ca.crt`
const SFW_CA_POSIX_KEY = `$HOME/${SFW_CA_HOME_RELATIVE_DIR}/ca.key`
const SFW_CA_WINDOWS_CERT = `%USERPROFILE%\\${SFW_CA_HOME_RELATIVE_DIR.replace(/\//g, '\\')}\\ca.crt`
const SFW_CA_WINDOWS_KEY = `%USERPROFILE%\\${SFW_CA_HOME_RELATIVE_DIR.replace(/\//g, '\\')}\\ca.key`

const SFW_CA_POSIX_LINES = [
  '# Keel Firewall persistent CA — point sfw at a STABLE pair so the cert',
  '# can live in the OS trust store. Without it sfw mints a throwaway CA per',
  "# invocation and every non-Node client (pnpm's Rust tarball fetcher,",
  '# cargo, uv, go, git) fails TLS with UnknownIssuer. Guarded: a machine',
  '# that has not run `pnpm run setup:sfw-ca` is left exactly as it was.',
  `if [ -r "${SFW_CA_POSIX_CERT}" ] && [ -r "${SFW_CA_POSIX_KEY}" ]; then`,
  `  export SFW_CA_CERT_PATH="${SFW_CA_POSIX_CERT}"`,
  `  export SFW_CA_KEY_PATH="${SFW_CA_POSIX_KEY}"`,
  'fi',
]

const SFW_CA_WINDOWS_LINES = [
  'rem Keel Firewall persistent CA — see sfwCaPosixExportLines for why.',
  `if not exist "${SFW_CA_WINDOWS_CERT}" goto :sfwcadone`,
  `if not exist "${SFW_CA_WINDOWS_KEY}" goto :sfwcadone`,
  `set "SFW_CA_CERT_PATH=${SFW_CA_WINDOWS_CERT}"`,
  `set "SFW_CA_KEY_PATH=${SFW_CA_WINDOWS_KEY}"`,
  ':sfwcadone',
]

function posixShellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`
}

function posixTlsInputCaptureLines() {
  return [
    'if [ -z "${KEEL_TLS_TRUST_INPUTS_VERSION:-}" ]; then',
    `  KEEL_TLS_TRUST_CAPTURE="$(node --experimental-strip-types ${posixShellQuote(TLS_TRUST_INPUTS_HELPER)} --capture)" || { echo "pnpm: TLS input snapshot failed; run the keel tools setup." >&2; exit 126; }`,
    '  while IFS= read -r KEEL_TLS_TRUST_LINE; do',
    '    KEEL_TLS_TRUST_KEY="${KEEL_TLS_TRUST_LINE%%=*}"',
    '    KEEL_TLS_TRUST_VALUE="${KEEL_TLS_TRUST_LINE#*=}"',
    '    case "$KEEL_TLS_TRUST_KEY" in',
    '      KEEL_TLS_TRUST_INPUTS_VERSION|KEEL_TLS_TRUST_INPUT_*) export "$KEEL_TLS_TRUST_KEY=$KEEL_TLS_TRUST_VALUE" ;;',
    '    esac',
    '  done <<< "$KEEL_TLS_TRUST_CAPTURE"',
    '  unset KEEL_TLS_TRUST_CAPTURE KEEL_TLS_TRUST_LINE KEEL_TLS_TRUST_KEY KEEL_TLS_TRUST_VALUE',
    'fi',
    'if [ "${KEEL_TLS_TRUST_INPUTS_VERSION:-}" != "1" ]; then',
    '  echo "pnpm: TLS input snapshot is invalid; run the keel tools setup." >&2',
    '  exit 126',
    'fi',
  ]
}

function windowsTlsInputCaptureLines() {
  return [
    'pushd "%~dp0"',
    'if errorlevel 1 exit /b 126',
    'if not defined KEEL_TLS_TRUST_INPUTS_VERSION for /f "tokens=1,* delims==" %%A in (\'node --experimental-strip-types "tls-trust-inputs.mts" --capture\') do set "%%A=%%B"',
    'popd',
    'if not "%KEEL_TLS_TRUST_INPUTS_VERSION%"=="1" echo pnpm: TLS input snapshot is invalid; run the keel tools setup. 1>&2',
    'if not "%KEEL_TLS_TRUST_INPUTS_VERSION%"=="1" exit /b 126',
  ]
}

// Env-var sentinel name for a shimmed command's own-recursion guard. The shim
// exports it before handing off to sfw, so a re-entrant invocation — a child
// process the wrapped tool spawns, or the tool re-invoking its OWN name via a
// bare PATH lookup — skips straight to the real binary instead of stripping
// the shared bin dir from PATH. Stripping the WHOLE bin dir (the pre-fix
// shape) took every OTHER racked shim down with it for every child process:
// a child `uv` invocation inside `pnpm run check` fell through to a stale
// Homebrew copy instead of the racked pin, tripping
// path-tools-are-at-pinned-version. Uppercase + non-alnum -> "_" keeps the
// name a valid shell/batch identifier for any future ecosystem command.
export function sentinelVarFor(cmd) {
  return `KEEL_SHIM_ACTIVE_${cmd.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

function pnpmShimPin() {
  const version = jq('pnpm', 'version')
  return typeof version === 'string' &&
    /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)
    ? version
    : ''
}

function posixPnpmPinLines(real) {
  const pin = pnpmShimPin()
  return [
    `if [ -z "${pin}" ] || [ ! -x "${real}" ]; then`,
    '  echo "pnpm: managed binary or canonical pin missing; run the keel tools setup." >&2',
    '  exit 126',
    'fi',
    `KEEL_PNPM_VERSION="$(pnpm_config_pm_on_fail=ignore "${real}" --version 2>/dev/null)" || { echo "pnpm: managed version check failed; run the keel tools setup." >&2; exit 126; }`,
    `if [ "$KEEL_PNPM_VERSION" != "${pin}" ]; then`,
    `  echo "pnpm: managed binary ${real} reports $KEEL_PNPM_VERSION; wanted ${pin}. Run the keel tools setup." >&2`,
    '  exit 126',
    'fi',
  ]
}

function windowsPnpmPinLines(real) {
  const pin = pnpmShimPin()
  return [
    `if "${pin}"=="" goto :pnpm_pin_failed`,
    `if not exist "${real}" goto :pnpm_pin_failed`,
    'set "KEEL_PNPM_VERSION="',
    `for /f "delims=" %%v in ('set "pnpm_config_pm_on_fail=ignore" ^& "${real}" --version 2^>nul ^|^| echo pnpm-version-failed') do set "KEEL_PNPM_VERSION=%%v"`,
    `if "%KEEL_PNPM_VERSION%"=="${pin}" goto :pnpm_pin_ok`,
    ':pnpm_pin_failed',
    `echo pnpm: managed binary "${real}" does not report ${pin}; run the keel tools setup. 1>&2`,
    'exit /b 126',
    ':pnpm_pin_ok',
  ]
}

// POSIX (bash) body for a real-tool sfw shim: an env-sentinel recursion guard,
// then the trap-and-reap sfw wrap. Mirrors the CI action's "Create sfw shims"
// step (POSIX branch) — keep both in lockstep.
export function posixRealShimLines(cmd, sfwBin, real, credentials) {
  const sentinel = sentinelVarFor(cmd)
  const dispatch = credentials
    ? `"${credentials.node}" "${credentials.bridge}" --exec-optional "${sfwBin}" "${real}"`
    : `"${sfwBin}" "${real}"`
  return [
    '#!/bin/bash',
    ...(cmd === 'pnpm' ? posixPnpmPinLines(real) : []),
    `if [ -n "\${${sentinel}:-}" ]; then`,
    `  exec "${real}" "$@"`,
    'fi',
    `export ${sentinel}=1`,
    // Only sfw-ENTERPRISE parses this (src/sfw-enterprise/config.ts); it is
    // inert for the free build, so setting it unconditionally is safe.
    // Enterprise's built-in default is 'block', which fails dev workflows
    // that reach hosts outside registries[] — and, once
    // example-org/firewall#147 lands, a registry hostname that resolves to a
    // LOCAL address (a test mock aliased via /etc/hosts) also becomes an
    // unknown host, so 'block' would newly break those setups too. Setting
    // 'ignore' keeps both working; registry scanning is unaffected either
    // way, since it is decided before the unknown-host policy runs.
    'export SFW_UNKNOWN_HOST_ACTION=ignore',
    // Persistent-CA env pair. INLINED, not imported: this file is the dep-0
    // bootstrap tier (system Node, no node_modules, no type stripping assumed),
    // so it cannot import the canonical
    // `.claude/hooks/vowen/_shared/sfw-ca.mts`. The
    // `sfw-ca-env-is-wired` check compares these lines against that module's
    // `sfwCaPosixExportLines()` byte for byte, so the copy cannot drift.
    ...SFW_CA_POSIX_LINES,
    ...(cmd === 'pnpm' ? posixTlsInputCaptureLines() : []),
    // uv-only: opt the Keel Firewall into malware scanning of the packages a
    // `uv` install resolves, parallel to the pnpm supply-chain gate. Harmless
    // where unrecognized; enables the check where sfw honors it.
    ...(cmd === 'uv' ? ['export UV_MALWARE_CHECK=1'] : []),
    'if [ -t 0 ] && [ -t 1 ]; then',
    `  exec ${dispatch} "$@"`,
    'fi',
    'set -m',
    `${dispatch} "$@" &`,
    'sfw_pid=$!',
    'trap "kill -TERM -$sfw_pid 2>/dev/null" EXIT',
    'trap "kill -INT  -$sfw_pid 2>/dev/null" INT',
    'trap "kill -TERM -$sfw_pid 2>/dev/null" TERM HUP',
    'wait "$sfw_pid"',
    'exit $?',
  ]
}

// Windows (.cmd) body for a real-tool sfw shim: the same sentinel guard, no
// trap-and-reap (batch has no POSIX process groups — see tools.mjs).
// goto/label instead of an `if defined (...)` block: cmd.exe substitutes
// %errorlevel% once at PARSE time for everything inside a single parenthesized
// block, so reading it there would capture the exit code from BEFORE the
// guarded command ran.
export function windowsRealShimLines(cmd, sfwBin, real, credentials) {
  const sentinel = sentinelVarFor(cmd)
  const dispatch = credentials
    ? `"${credentials.node}" "${credentials.bridge}" --exec-optional "${sfwBin}" "${real}"`
    : `"${sfwBin}" "${real}"`
  return [
    '@echo off',
    ...(cmd === 'pnpm' ? windowsPnpmPinLines(real) : []),
    `if defined ${sentinel} goto :real`,
    `set "${sentinel}=1"`,
    'set "SFW_UNKNOWN_HOST_ACTION=ignore"',
    ...SFW_CA_WINDOWS_LINES,
    ...(cmd === 'pnpm' ? windowsTlsInputCaptureLines() : []),
    ...(cmd === 'uv' ? ['set "UV_MALWARE_CHECK=1"'] : []),
    `${dispatch} %*`,
    'exit /b %errorlevel%',
    ':real',
    `"${real}" %*`,
    'exit /b %errorlevel%',
  ]
}

// Per-command install hint surfaced when a wrapped tool isn't on PATH (the shim
// becomes a helpful-error stub). Mirrors the CI action's hint table.
export function hintFor(cmd) {
  switch (cmd) {
    case 'npm':
      return 'Install Node.js (which provides npm) from https://nodejs.org or via nvm: https://github.com/nvm-sh/nvm'
    case 'yarn':
      return 'Install Yarn from https://yarnpkg.com'
    case 'pnpm':
      return 'Run the keel setup: `node scripts/vowen/setup/tools.mjs` (installs pnpm via dlx+integrity — the keel does NOT use corepack).'
    case 'pip':
    case 'pip3':
      return `Install Python (which provides ${cmd}) from https://www.python.org or via brew: brew install python`
    case 'uv':
      return 'Install uv from https://docs.astral.sh/uv/getting-started/installation/'
    case 'cargo':
      return 'Install Rust (which provides cargo) from https://rustup.rs'
    case 'gem':
      return 'Install Ruby (which provides gem) via brew: brew install ruby'
    case 'bundler':
      return 'Install bundler via gem: gem install bundler'
    case 'nuget':
      return 'Install NuGet from https://www.nuget.org/downloads or via brew: brew install nuget'
    case 'go':
      return 'Install Go from https://go.dev/dl or via brew: brew install go'
    default:
      return `Install ${cmd} from your package manager`
  }
}

function readPnpmShimDispatch(original, windows, real, shim) {
  const dispatch = original
    .split(/\r?\n/)
    .find(line => (windows ? line.endsWith(' %*') : line.endsWith(' "$@" &')))
  // Capture the two quoted launcher paths before the literal --exec boundary.
  const wrapped = /^"([^"\r\n]+)" "([^"\r\n]+)" --exec(?:-optional)? /.exec(
    dispatch ?? '',
  )
  const credentials = wrapped
    ? { node: wrapped[1], bridge: wrapped[2] }
    : undefined
  const firewallDispatch = wrapped
    ? dispatch.slice(wrapped[0].length)
    : dispatch
  // Capture the quoted firewall and real-tool paths at the dispatch start.
  const match = /^"([^"\r\n]+)" "([^"\r\n]+)" /.exec(firewallDispatch ?? '')
  if (!match || match[2] !== real || !existsSync(match[1])) {
    throw new Error(
      `Invalid managed pnpm shim at ${shim}; expected its existing SFW dispatcher and rack path. Run keel tools setup.`,
    )
  }
  const firewall = statSync(match[1])
  if (!firewall.isFile() || (!IS_WINDOWS && (firewall.mode & 0o111) === 0)) {
    throw new Error(
      `Invalid SFW executable at ${match[1]}; expected an executable file. Run keel tools setup.`,
    )
  }
  return { __proto__: null, credentials, firewall: match[1] }
}

function refreshOnePnpmShim(real, config) {
  const opts = { __proto__: null, ...config }
  const windows = opts.windows ?? IS_WINDOWS
  const shim =
    opts.shimPath ??
    path.join(opts.shimDir ?? BIN_DIR, windows ? 'pnpm.cmd' : 'pnpm')
  if (!existsSync(shim)) {
    return undefined
  }
  const { credentials, firewall } = readPnpmShimDispatch(
    readFileSync(shim, 'utf8'),
    windows,
    real,
    shim,
  )
  const previousHelper = TLS_TRUST_INPUTS_HELPER
  try {
    installTlsTrustInputsHelper({ binDir: path.dirname(shim) })
    const lines = windows
      ? windowsRealShimLines('pnpm', firewall, real, credentials)
      : posixRealShimLines('pnpm', firewall, real, credentials)
    const newline = windows ? '\r\n' : '\n'
    const staging = mkdtempSync(path.join(path.dirname(shim), '.pnpm-shim-'))
    try {
      const staged = path.join(staging, path.basename(shim))
      writeFileSync(staged, lines.join(newline) + newline)
      chmodSync(staged, 0o755)
      renameSync(staged, shim)
    } finally {
      // oxlint-disable-next-line keel/prefer-safe-delete -- dep-0 bootstrap
      rmSync(staging, { recursive: true, force: true })
    }
  } finally {
    TLS_TRUST_INPUTS_HELPER = previousHelper
  }
  return shim
}

export function refreshPnpmShim(real, options = {}) {
  if ((options.windows ?? IS_WINDOWS) && !options.shimPath) {
    refreshOnePnpmShim(real, { ...options, windows: false })
  }
  return refreshOnePnpmShim(real, options)
}
