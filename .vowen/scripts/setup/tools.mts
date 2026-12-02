/**
 * @file Local from-scratch tool bootstrap — the LOCAL-dev counterpart of
 *   vowen-registry's `.github/actions/setup` composite action, running the
 *   SAME steps via the SAME `lib/` helpers so `local == CI`. On a bare machine
 *   (system Node only, before pnpm / node_modules exist) it: Tools install
 *   under `~/.vowen/_vowen/`: real binaries racked at
 *   `rack/<tool>/<version>/…`, with a flat handle per tool in `bin/` (the one
 *   dir on PATH — the shim IS the bin, npm prefix/bin ⟷ lib/node_modules,
 *   Homebrew bin/ ⟷ Cellar). Steps:
 *
 *   1. installs pnpm — version + per-platform asset/integrity from the local
 *      `external-tools.json`, downloaded + SRI-verified + extracted by
 *      `lib/install-tool.mjs`. NO corepack.
 *   2. installs the first-party Vowen PURL Guard and generates universal
 *      package-manager shims in `bin/`.
 *   3. bootstraps declared zero-dep foundation packages into `node_modules/`
 *      through the shared PURL Guard + lockfile-SRI verifier so root scripts /
 *      .claude/hooks can import them before `pnpm install` runs.
 *      Dependency-free on purpose: it provisions pnpm itself, so it can only
 *      use system Node + `node:` builtins (dependencies are not on disk yet).
 *      Idempotent: re-running with the pinned versions already installed is a
 *      no-op. Accepts `--ci` (reserved; CI calls this same script via the setup
 *      action — currently a no-op locally). Usage: node tools.mjs [--ci]
 */

// Pre-pnpm bootstrap: this runs before node_modules exists, so the lib spawn
// wrapper is not importable and sync child_process is the only option. Same
// constraint as lib/install-tool.mjs.
// oxlint-disable-next-line vowen/prefer-async-spawn -- pre-pnpm bootstrap
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

// Shared zero-dep substrate (dir layout + jq/installTool/log/…). Each per-tool
// installer is its own sibling module importing the same substrate, so this
// orchestrator stays small and adding a tool is one new lib/install-<tool>.mjs.
import {
  BIN_DIR,
  compareVersions,
  detectPlatform,
  jq,
  log,
  rackedBinFor,
  REPO_ROOT,
  resolveReal,
} from './lib/bootstrap-common.mts'
import { installAstGrep } from './lib/install-ast-grep.mts'
import { installFff } from './lib/install-fff.mts'
import { installMise } from './lib/install-mise.mts'
import { installNpm } from './lib/install-npm.mts'
import { installPnpm } from './lib/install-pnpm.mts'
import { activateManagedPnpm } from './lib/pnpm-path.mts'
import { cleanupRuntimeTlsTrust } from './tls/trust/cleanup.mts'
import { installUv } from './lib/install-uv.mts'

// ── stale-rack auto-detect ───────────────────────────────────────────────────
// Before the shims are (re)generated, self-heal a tool whose rack is missing or
// stale: a racked/shimmed package manager that resolves on bare PATH BELOW its
// external-tools.json floor (a Homebrew uv@0.9.x, a corepack pnpm) means the
// rack was never installed or was left at an old pin. Re-run that tool's
// installer so resolveReal() can wrap the PINNED racked binary — otherwise the
// proxy shim would wrap the below-floor stray and only trip
// path-tools-are-at-pinned-version later. Returns nothing; installers are
// idempotent, a present, current rack is a no-op.
// The `major.minor.patch` a tool binary reports for `--version`, or '' when the
// probe failed or printed nothing version-shaped. An empty answer is treated as
// "cannot prove it meets the pin", which refreshes rather than trusts.
function reportedToolVersion(binPath) {
  const v = spawnSync(binPath, ['--version'], { encoding: 'utf8' })
  if (v.status !== 0 || typeof v.stdout !== 'string') {
    return ''
  }
  return /\d+\.\d+\.\d+/.exec(v.stdout)?.[0] ?? ''
}

// True when `tool` needs its pinned version racked, and logs the reason. Two
// shapes qualify: a racked copy below the pin, and no rack at all with a
// bare-PATH copy below the pin that would otherwise win the shim.
function rackNeedsRefresh(tool, pinned) {
  const rackBin = rackedBinFor(tool)
  if (rackBin) {
    // Rack present — verify it meets the pin; a sub-pin racked copy is stale.
    const reported = reportedToolVersion(rackBin)
    if (
      reported &&
      (tool === 'pnpm'
        ? reported === pinned
        : compareVersions(reported, pinned) >= 0)
    ) {
      return false
    }
    log(
      `· ${tool} rack needs refresh (saw ${reported || '?'}, wanted ${pinned})`,
    )
    return true
  }
  if (tool === 'pnpm') {
    return true
  }
  // No rack on disk; if a bare-PATH copy is below floor it would win the
  // shim — rack the pinned version so it can't.
  const bare = resolveReal(tool)
  if (!bare) {
    return false
  }
  const reported = reportedToolVersion(bare)
  if (reported && compareVersions(reported, pinned) >= 0) {
    return false
  }
  log(
    `· ${tool} on PATH is ${reported || 'unknown'} (< pin ${pinned}) and not racked — installing pinned version`,
  )
  return true
}

function refreshStaleRacks(platform) {
  // Map a shimmed tool → its pinned version + the installer that racks it. Only
  // tools the vowen both racks AND version-pins are self-healed; the rest fall
  // through to resolveReal's bare-PATH path unchanged.
  const racked = [
    { installer: () => installPnpm(platform), tool: 'pnpm' },
    { installer: () => installUv(platform), tool: 'uv' },
  ]
  for (let i = 0, { length } = racked; i < length; i += 1) {
    const { installer, tool } = racked[i]
    const pinned = jq(tool, 'version')
    if (!pinned) {
      continue
    }
    if (!rackNeedsRefresh(tool, pinned)) {
      continue
    }
    installer()
  }
}

// ── 4. bootstrap zero-dep packages into node_modules/ ────────────────────────
function bootstrapZeroDepPackages() {
  const script = path.join(
    REPO_ROOT,
    'scripts',
    'vowen',
    'setup',
    'bootstrap/zero-dep-packages.mjs',
  )
  const result = spawnSync(
    process.execPath,
    [script, '--repo-root', REPO_ROOT],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  )
  if (result.status !== 0) {
    process.exitCode = 1
    throw new Error('zero-dependency package bootstrap failed')
  }
}

function setupPurlGuard() {
  const script = path.join(
    REPO_ROOT,
    '.vowen',
    'scripts',
    'setup',
    'purl-guard-shims.mts',
  )
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script],
    {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: 'inherit',
    },
  )
  if (result.status !== 0) {
    process.exitCode = 1
    throw new Error('first-party Vowen PURL Guard setup failed')
  }
}

function bootstrapTlsTrust() {
  if (tlsBootstrapIsReady()) {
    return
  }
  if (
    process.execArgv.some(argument =>
      // Match CA flags that replace or disable the filtered OpenSSL roots.
      /^--(?:no[-_]use[-_]openssl[-_]ca|use[-_]bundled[-_]ca|use[-_]system[-_]ca)(?:=|$)/.test(
        argument,
      ),
    )
  ) {
    throw new Error(
      'Node TLS startup flags conflict with the vowen filtered CA policy.',
    )
  }
  const script = path.join(
    REPO_ROOT,
    'scripts',
    'vowen',
    'setup',
    'tls',
    'run.mts',
  )
  const prepared = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script, '--bootstrap'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        VOWEN_TLS_PARENT_EXEC_ARGV: JSON.stringify(process.execArgv),
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  if (prepared.status !== 0 || typeof prepared.stdout !== 'string') {
    throw new Error('persistent TLS trust bootstrap failed')
  }
  const childEnv = { ...process.env }
  const lines = prepared.stdout.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const separator = line.indexOf('=')
    if (separator <= 0) {
      continue
    }
    childEnv[line.slice(0, separator)] = line.slice(separator + 1)
  }
  childEnv['VOWEN_TLS_TRUST_BOOTSTRAPPED'] = '1'
  const entry = path.resolve(process.argv[1])
  let exitCode = 1
  try {
    const relaunched = spawnSync(
      process.execPath,
      ['--use-openssl-ca', entry, ...process.argv.slice(2)],
      { cwd: REPO_ROOT, env: childEnv, stdio: 'inherit' },
    )
    exitCode = relaunched.status ?? 1
  } finally {
    cleanupRuntimeTlsTrust(childEnv['VOWEN_TLS_TRUST_RUNTIME_DIRECTORY'], {
      inheritedDirectory: process.env['VOWEN_TLS_TRUST_RUNTIME_DIRECTORY'],
    })
  }
  process.exit(exitCode)
}

function tlsBootstrapIsReady() {
  if (process.env['VOWEN_TLS_TRUST_BOOTSTRAPPED'] !== '1') {
    return false
  }
  const script = path.join(
    REPO_ROOT,
    'scripts',
    'vowen',
    'setup',
    'tls',
    'run.mts',
  )
  const checked = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script, '--check-bootstrap'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        VOWEN_TLS_PARENT_EXEC_ARGV: JSON.stringify(process.execArgv),
      },
      stdio: 'ignore',
    },
  )
  return checked.status === 0
}

function main() {
  bootstrapTlsTrust()
  // --ci is reserved: CI invokes this same script via the setup action. It is
  // currently a no-op locally (CI/local share the steps below).
  const platform = detectPlatform()
  log(`Platform: ${platform}`)
  installMise(platform)
  const pnpmBin = installPnpm(platform)
  // The just-racked pnpm is NOT yet on PATH. PURL Guard setup below wraps the
  // REAL tool via resolveReal(), which resolves through `command -v` on PATH —
  // so prepend the rack pnpm dir now, else the pnpm shim falls back to the
  // "not installed" error stub and `pnpm install` exits 127, broke publish-bundle.
  if (pnpmBin) {
    process.env['PATH'] =
      `${path.dirname(pnpmBin)}${path.delimiter}${process.env['PATH'] ?? ''}`
  }
  // node → pnpm → npm: override node's bundled npm with the pinned, verified
  // version, no self-update, before anything shells out to npm.
  installNpm()
  // Self-heal any racked/shimmed package manager whose rack is missing or below
  // its external-tools.json floor (e.g. a Homebrew uv shadowing the racked pin)
  // BEFORE the shims are written — so PURL Guard setup → resolveReal wraps the
  // PINNED racked binary, not the below-floor stray.
  refreshStaleRacks(platform)
  // uv BEFORE PURL Guard setup: installUv writes a plain exec-the-rack shim in
  // its standalone-bootstrap form, then proxy setup replaces it. uv also
  // guarantees a hash-locked install for the uv-project tools (SkillSpector's
  // uv.lock) that run after the bootstrap.
  installUv(platform)
  setupPurlGuard()
  activateManagedPnpm({
    ci: process.argv.includes('--ci') || process.env.CI === 'true',
  })
  installFff(platform)
  installAstGrep(platform)
  bootstrapZeroDepPackages()
  // CI: pnpm + the tool shims live in BIN_DIR, which is NOT on PATH for the
  // later workflow steps. `--ci` persists it via $GITHUB_PATH so the next
  // `pnpm install` step resolves the pnpm shim — a raw `node tools.mjs`
  // without this leaves pnpm unfindable (exit 127, which broke publish-bundle).
  if (process.argv.includes('--ci') && process.env['GITHUB_PATH']) {
    appendFileSync(process.env['GITHUB_PATH'], `${BIN_DIR}\n`)
    log(`✓ added ${BIN_DIR} to GITHUB_PATH`)
  }
  log('✓ tools complete.')
}

main()
