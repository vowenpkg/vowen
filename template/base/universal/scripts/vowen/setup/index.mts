#!/usr/bin/env node
/**
 * @file Full repo setup wizard — runs the keel steps in order, then any
 *   repo-owned steps discovered in scripts/repo/setup/. Each keel step is also
 *   runnable independently via `pnpm run` setup:<name>. Usage: pnpm setup-all.
 */

import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { isCI } from '@fleet/lib-stable/env/ci'
import { getScriptLogger } from '../process/script-output.mts'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { parseCanonicalMcpConfig, writeCodexAdapters } from '../mcp/config.mts'
import { discoverRepoSetup } from '../member/repo-setup.mts'
import { runMain } from '../process/main/run.mts'
import { installService } from '../ai/balancer/service.mts'
import { REPO_ROOT, SECURITY_TOOLS_INSTALL_PATH } from '../paths.mts'
import { setupBrew } from './brew.mts'
import { setupBrowserBridgeIfApplicable } from './browser/bridge.mts'
import { setupDeveloperTools } from './developer-tools.mts'
import { setupGo } from './go.mts'
import { setupPython } from './python.mts'
import { setupRefero } from './refero.mts'
import { setupRust } from './rust.mts'
import { setupSfwCa } from './sfw-ca.mts'
import { setupSockeyeRelease } from './sockeye.mts'
import { setupXcodeLicense } from './xcode-license.mts'
import { activateManagedPnpm } from './lib/pnpm-path.mjs'
import { cleanupRuntimeTlsTrust } from './tls-trust-cleanup.mjs'

import type { EcosystemStepResult } from './ecosystems.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const logger = getScriptLogger()

// The per-ecosystem provisioning steps, alphabetical. Each self-detects and
// no-ops (skips) when its ecosystem or platform does not apply, so the whole
// list runs unconditionally. Also runnable standalone via `pnpm run` setup:<eco>.
const ECOSYSTEM_STEPS: ReadonlyArray<
  readonly [string, () => Promise<EcosystemStepResult>]
> = [
  ['setup:brew', setupBrew],
  ['setup:browser', setupBrowserBridgeIfApplicable],
  ['setup:developer-tools', setupDeveloperTools],
  ['setup:go', setupGo],
  ['setup:python', setupPython],
  ['setup:refero', setupRefero],
  ['setup:rust', setupRust],
  ['setup:sfw-ca', setupSfwCa],
  ['setup:xcode', setupXcodeLicense],
]

export function run(script: string, extraArgs: string[] = []): boolean {
  const r = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script, ...extraArgs],
    { cwd: REPO_ROOT, stdio: scriptStdio('inherit') },
  )
  return r.status === 0
}

// True only when every named step succeeded.
export function allStepsOk(
  results: ReadonlyArray<readonly [string, boolean]>,
): boolean {
  return results.every(([, ok]) => ok)
}

export function assertNoSetupArgs(argv: readonly string[]): void {
  if (argv.length > 0) {
    throw new Error(
      `Setup argument refused. Where: setup-all. Saw: ${argv[0]}; wanted the capability-detected setup flow. Fix: run \`pnpm setup-all\` without options; use the dedicated token rotation command when required.`,
    )
  }
}

// Render the "=== Summary ===" checklist lines for the setup results.
export function formatSummaryLines(
  results: ReadonlyArray<readonly [string, boolean]>,
): string[] {
  return results.map(([name, ok]) => `  ${ok ? '✓' : '✗'} ${name}`)
}

// Generate the gitignored, generated-untracked `.codex` adapters from the
// committed `.mcp.json`. A pure repo-local projection (writes files, installs
// nothing), so it runs UNCONDITIONALLY — never behind `--skip-tools`, like the
// Claude-config step — otherwise `setup-all --skip-tools` would leave a member
// with no Codex MCP config or PreToolUse guard. A missing `.mcp.json` is not a
// failure, nothing to project. See docs/vowen/agents.md/release-vs-cascade.md.
export function generateCodexAdapters(): boolean {
  const canonicalPath = path.join(REPO_ROOT, '.mcp.json')
  if (!existsSync(canonicalPath)) {
    return true
  }
  try {
    writeCodexAdapters(
      REPO_ROOT,
      parseCanonicalMcpConfig(readFileSync(canonicalPath, 'utf8')),
    )
    return true
  } catch (e) {
    logger.error(`Codex adapters — ${errorMessage(e)}`)
    return false
  }
}

export async function main(): Promise<void> {
  assertNoSetupArgs(getScriptArgs())
  if (!tlsTrustRuntimeIsReady()) {
    bootstrapTlsTrust()
    return
  }
  const results: Array<[string, boolean]> = []

  logger.log('=== Keel Repo Setup ===')
  logger.log('')

  logger.log('── TLS trust ───────────────────────────────')
  results.push(['TLS trust', run(path.join(__dirname, 'tls', 'run.mts'))])
  logger.log('')

  logger.log('── Tools (pnpm + sfw + bootstrap) ─────────')
  const toolsOk = run(path.join(__dirname, 'tools.mjs'))
  results.push(['Tools', toolsOk])
  if (toolsOk) {
    activateManagedPnpm({ ci: isCI() })
    results.push([
      'Sockeye (evergreen, keel-owned)',
      (await setupSockeyeRelease()).ok,
    ])
  }
  logger.log('')

  logger.log('── Token ──────────────────────────────────')
  results.push(['Token', run(path.join(__dirname, 'token.mts'))])
  logger.log('')

  logger.log('── Claude config ──────────────────────────')
  results.push(['Claude config', run(path.join(__dirname, 'claude.mts'))])
  logger.log('')

  logger.log('── iTerm2 config ──────────────────────────')
  results.push([
    'iTerm2 config',
    run(path.join(__dirname, 'iterm2', 'run.mts')),
  ])
  logger.log('')

  // Pure repo-local projection (.mcp.json → .codex) — always-run, never gated
  // by --skip-tools, since it writes only into this repo.
  logger.log('── Codex adapters ─────────────────────────')
  results.push(['Codex adapters', generateCodexAdapters()])
  logger.log('')

  // The balancer supervisor registers a host service.
  //
  // Not optional in spirit: the in-harness watchdogs cannot restart the proxy,
  // because the harness is what the proxy serves. When it dies the model calls
  // fail, the agent stops responding, and nothing is left running to fire a
  // hook. Only an out-of-harness supervisor can recover that.
  logger.log('── AI balancer supervisor ─────────────────')
  results.push(['AI balancer supervisor', (await installService()) === 0])
  logger.log('')

  logger.log('── Security Tools ─────────────────────────')
  results.push(['Security tools', run(SECURITY_TOOLS_INSTALL_PATH)])
  logger.log('')

  logger.log('── Hook snapshot ──────────────────────────')
  results.push([
    'Hook snapshot',
    run(path.join(__dirname, 'hook-snapshot.mts')),
  ])
  logger.log('')

  // Per-ecosystem provisioning (local == CI): brew / go / python / rust, each
  // self-detecting and installing only through the locked/soaked artifact.
  for (const [name, step] of ECOSYSTEM_STEPS) {
    logger.log(`── ${name} ─────────────────────────────────`)
    const result = await step()
    results.push([name, result.ok])
    logger.log('')
  }

  // Repo-owned setup steps (scripts/repo/setup/*.mts) — the keel/repo split.
  // Absent in most members; the keel ships the native-host + extension
  // steps here. Ordered by filename (see discoverRepoSetup).
  for (const rel of discoverRepoSetup(REPO_ROOT)) {
    const name = path.basename(rel, '.mts')
    logger.log(`── ${name} ─────────────────────────────────`)
    results.push([name, run(path.join(REPO_ROOT, rel))])
    logger.log('')
  }

  logger.log('=== Summary ===')
  for (const line of formatSummaryLines(results)) {
    logger.log(line)
  }

  if (!allStepsOk(results)) {
    logger.error('')
    logger.warn('Some steps failed — see above.')
    process.exitCode = 1
  } else {
    logger.log('')
    logger.log('All setup steps complete.')
  }
}

function tlsTrustRuntimeIsReady(): boolean {
  if (getEnvValue('KEEL_TLS_TRUST_BOOTSTRAPPED') !== '1') {
    return false
  }
  const script = path.join(__dirname, 'tls', 'run.mts')
  const checked = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script, '--check-bootstrap'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        KEEL_TLS_PARENT_EXEC_ARGV: JSON.stringify(process.execArgv),
      },
      stdio: 'ignore',
    },
  )
  return checked.status === 0
}

function bootstrapTlsTrust(): void {
  if (
    process.execArgv.some(argument =>
      // Match CA flags that replace or disable the filtered OpenSSL roots.
      /^--(?:no[-_]use[-_]openssl[-_]ca|use[-_]bundled[-_]ca|use[-_]system[-_]ca)(?:=|$)/.test(
        argument,
      ),
    )
  ) {
    throw new Error(
      'Node TLS startup flags conflict with the keel filtered CA policy.',
    )
  }
  const script = path.join(__dirname, 'tls', 'run.mts')
  const prepared = spawnSync(
    process.execPath,
    ['--experimental-strip-types', script, '--bootstrap'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        KEEL_TLS_PARENT_EXEC_ARGV: JSON.stringify(process.execArgv),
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
    const line = lines[index]!
    const separator = line.indexOf('=')
    if (separator > 0) {
      childEnv[line.slice(0, separator)] = line.slice(separator + 1)
    }
  }
  childEnv['KEEL_TLS_TRUST_BOOTSTRAPPED'] = '1'
  const entry = path.resolve(process.argv[1]!)
  const relaunchArgs = process.execArgv.filter(
    argument => argument !== '--use-openssl-ca',
  )
  relaunchArgs.push('--use-openssl-ca', entry, ...process.argv.slice(2))
  let exitCode = 1
  try {
    const relaunched = spawnSync(process.execPath, relaunchArgs, {
      cwd: REPO_ROOT,
      env: childEnv,
      stdio: 'inherit',
    })
    exitCode = relaunched.status ?? 1
  } finally {
    cleanupRuntimeTlsTrust(childEnv['KEEL_TLS_TRUST_RUNTIME_DIRECTORY'], {
      inheritedDirectory: getEnvValue('KEEL_TLS_TRUST_RUNTIME_DIRECTORY'),
    })
  }
  process.exit(exitCode)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the full repo setup wizard: keel steps in order, then repo-owned steps',
  help: 'Usage: pnpm setup-all',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
