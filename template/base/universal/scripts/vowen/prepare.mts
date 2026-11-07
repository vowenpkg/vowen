#!/usr/bin/env node
/*
 * @file prepare lifecycle orchestrator. Runs after `pnpm install` completes.
 *   Kept as a script (not inline in package.json) so it can be tested, linted,
 *   and updated by the keel cascade. Steps:
 *
 *   1. Install keel git hooks.
 *   2. Rebuild the V8 hook snapshot when this checkout's settings.json points
 *      at the native launcher but the launcher or its blob is missing.
 *
 *   Usage: node scripts/vowen/prepare.mts
 */

import { scriptStdio } from './process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { isCI } from '@fleet/lib-stable/env/ci'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from './process/script-output.mts'

import { getUserHomeDir } from '@fleet/lib-stable/paths/socket'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { spawnWithRetry } from '@fleet/lib-stable/process/spawn/with-retry'

import { chromeIsInstalled } from './ai/browser/chrome-binary.mts'
import { verifyBrowserBridgeInstallation } from './ai/browser/bridge/installation.mts'

import {
  dispatchManifestIsCurrent,
  dispatchTableIsCurrent,
} from './check/dispatch-table-is-current.mts'

import { bakePackVersion } from './gen/vowen-pack-version.mts'
import { writeSkillsMirror } from './gen/agents-skills-mirror.mts'
import { writeAllAdapters } from './gen/harness-adapters.mts'
import { bakePricingModule } from './gen/model-pricing-module.mts'
import { writeCodexHookConfig, writeMcpClientConfigs } from './mcp/config.mts'
import { hasKeelHookSource } from './member/vowen-source-present.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { OXLINT_PLUGIN_BUNDLE_PATH, REPO_ROOT } from './paths.mts'
import { probePackFreshness } from './prepare-cadence.mts'
import { healCodexPluginHooks } from './prepare/codex-plugin-hooks.mts'
import {
  healSecurityLayer,
  resolveSelfHealFindings,
  selfHealPaths,
} from './prepare/self-heal.mts'
import { main as hardenClaudeConfig } from './setup/claude/run.mts'
import { applyIterm2Preferences, readIterm2Spec } from './setup/iterm2/run.mts'
import { setupBalancerAliases } from './setup/seed-balancer-aliases.mts'
import { activateManagedPnpm } from './setup/lib/pnpm-path.mjs'
import { installPnpm } from './setup/lib/install-pnpm.mjs'
import { refreshPnpmShim } from './setup/tools-sfw.mjs'
import type { setupBrowserBridgeIfApplicable } from './setup/browser/bridge.mts'

import type { ScriptMeta } from './process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const DISPATCH_DIR = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared')

const SETTINGS_PATH = path.join(REPO_ROOT, '.claude/settings.json')

const LAUNCHER_NAME = isWin32() ? 'dispatch-launcher.exe' : 'dispatch-launcher'

const logger = getScriptLogger()

async function ensureBrowserBridgeSupportReady(): Promise<void> {
  const host = await import('./setup/browser/maintenance/host.mts')
  await host.ensureBrowserMaintenanceHost()
  const retry = await import('./setup/browser/retry-service.mts')
  await retry.ensureBrowserBridgeRetryService()
}

async function prepareHealthyBrowserBridge(
  ensureSupport: () => Promise<void>,
  report: (message: string) => void,
): Promise<void> {
  try {
    await ensureSupport()
  } catch (error) {
    report(`prepare: browser bridge support deferred: ${errorMessage(error)}`)
  }
}

function browserBridgePrepareIsApplicable(config: {
  ci?: boolean | undefined
  chromeInstalled?: boolean | undefined
  platform?: NodeJS.Platform | undefined
}): boolean {
  if (config.ci ?? isCI()) {
    return false
  }
  if ((config.platform ?? process.platform) !== 'darwin') {
    return false
  }
  return config.chromeInstalled ?? chromeIsInstalled()
}

export async function checkBrowserBridgeDuringPrepare(
  options: {
    chromeInstalled?: boolean | undefined
    ci?: boolean | undefined
    inspect?: typeof verifyBrowserBridgeInstallation | undefined
    platform?: NodeJS.Platform | undefined
    report?: ((message: string) => void) | undefined
    ensureSupport?: (() => Promise<void>) | undefined
    setup?: typeof setupBrowserBridgeIfApplicable | undefined
  } = {},
): Promise<void> {
  const config = { __proto__: null, ...options }
  const platform = config.platform ?? process.platform
  if (!browserBridgePrepareIsApplicable(config)) {
    return
  }
  const report = config.report ?? ((message: string) => logger.warn(message))
  const installation = await (
    config.inspect ?? verifyBrowserBridgeInstallation
  )().catch(() => undefined)
  if (installation?.valid) {
    await prepareHealthyBrowserBridge(
      config.ensureSupport ?? ensureBrowserBridgeSupportReady,
      report,
    )
    return
  }
  try {
    const setup =
      config.setup ??
      (await import('./setup/browser/bridge.mts'))
        .setupBrowserBridgeIfApplicable
    const result = await setup({ platform })
    if (!result.ok || result.skipped) {
      report(
        `prepare: browser bridge setup deferred: ${result.reason ?? 'setup was skipped'}`,
      )
      return
    }
    logger.log('prepare: browser bridge installed.')
  } catch (error) {
    report(`prepare: browser bridge setup deferred: ${errorMessage(error)}`)
  }
}

export async function reconcileHookDispatch(): Promise<boolean> {
  if (!hasKeelHookSource(REPO_ROOT)) {
    return true
  }
  if (dispatchTableIsCurrent() && dispatchManifestIsCurrent()) {
    return true
  }
  // A native rolldown crash (SIGSEGV) is a transient CI-runner flake, not a
  // logic bug: the step is a pure, side-effect-free generator, safe to retry.
  return await run(
    'build:hook-bundle',
    'node',
    ['scripts/vowen/build/hook-bundle.mts'],
    { retries: 1 },
  )
}

export async function run(
  label: string,
  cmd: string,
  args: string[],
  options?: { retries?: number | undefined } | undefined,
): Promise<boolean> {
  try {
    const { retries } = options ?? {}
    if (retries) {
      await spawnWithRetry(cmd, args, {
        retries,
        stdio: scriptStdio('inherit'),
      })
    } else {
      await spawn(cmd, args, { stdio: scriptStdio('inherit') })
    }
    return true
  } catch (error) {
    logger.error(`${label} failed: ${errorMessage(error)}`)
    return false
  }
}

interface ClaudeSettings {
  hooks?:
    | Record<
        string,
        | Array<{
            hooks?: Array<{ command?: unknown | undefined }> | undefined
          }>
        | undefined
      >
    | undefined
}

/**
 * True when settings dispatches hooks through the native launcher. Only then
 * does a missing launcher matter: the keel default is
 * `node .claude/hooks/vowen/index.cjs`, which needs nothing built and is what
 * every member ships with.
 *
 * Walks the parsed hook commands rather than scanning the file text, so a
 * launcher named in an unrelated comment or a settings key cannot be mistaken
 * for one that actually dispatches.
 */
export function dispatchesThroughLauncher(settings: ClaudeSettings): boolean {
  const events = Object.values(settings.hooks ?? {})
  for (let i = 0, { length } = events; i < length; i += 1) {
    const matchers = events[i] ?? []
    for (let j = 0, matcherCount = matchers.length; j < matcherCount; j += 1) {
      const entries = matchers[j]?.hooks ?? []
      for (let k = 0, entryCount = entries.length; k < entryCount; k += 1) {
        const command = entries[k]?.command
        if (typeof command === 'string' && command.includes(LAUNCHER_NAME)) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * True when `blobPath` was built for a different node than the one running.
 *
 * The cache keys each blob under a `v<version>-<arch>-…` directory, and V8
 * refuses a blob from another version outright: `node --snapshot-blob` exits
 * 14 with "built with Node.js version X and the current Node.js version is Y".
 * That matters more than a missing file, because the launcher `execv`s — once
 * the exec succeeds there is no fallback left, so a stranded blob is a hard
 * failure rather than a slow path. A `.node-version` bump does exactly this.
 */
export function blobIsForAnotherRuntime(
  blobPath: string,
  nodeVersion: string,
): boolean {
  return !blobPath.includes(`v${nodeVersion}-`)
}

/**
 * True when the launcher this checkout dispatches through cannot actually run:
 * the binary is gone, a sidecar is gone, the sidecar names a blob that no
 * longer exists, or that blob belongs to another node. Any of those and hooks
 * stop working with nothing said.
 */
export function launcherIsBroken(
  dispatchDir: string,
  nodeVersion: string = process.versions.node,
): boolean {
  const launcher = path.join(dispatchDir, LAUNCHER_NAME)
  const blobSidecar = path.join(dispatchDir, 'snapshot-blob.path')
  if (!existsSync(launcher) || !existsSync(blobSidecar)) {
    return true
  }
  try {
    const blobPath = readFileSync(blobSidecar, 'utf8').trim()
    return (
      !existsSync(blobPath) || blobIsForAnotherRuntime(blobPath, nodeVersion)
    )
  } catch {
    return true
  }
}

/**
 * Write the non-Claude harness surfaces: the rule adapters every AI host reads,
 * the Codex + OpenCode MCP client configs projected from `.mcp.json`, and the
 * flat `.agents/skills/` mirror those two hosts discover skills through.
 *
 * Each failure is reported and swallowed independently, so one broken
 * projection cannot cost the other or the install.
 */
export function projectHarnessSurfaces(
  options: { repoRoot?: string | undefined } = {},
): void {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  try {
    writeAllAdapters(repoRoot)
  } catch (error) {
    logger.warn(`prepare: harness adapters skipped — ${errorMessage(error)}`)
  }
  try {
    writeCodexHookConfig(repoRoot)
  } catch (error) {
    logger.warn(`prepare: Codex hooks skipped — ${errorMessage(error)}`)
  }
  try {
    if (existsSync(path.join(repoRoot, '.mcp.json'))) {
      writeMcpClientConfigs(repoRoot)
    }
  } catch (error) {
    logger.warn(`prepare: MCP client configs skipped — ${errorMessage(error)}`)
  }
  try {
    writeSkillsMirror(repoRoot)
  } catch (error) {
    logger.warn(`prepare: skills mirror skipped — ${errorMessage(error)}`)
  }
}

/**
 * Put the AI balancer under a supervisor when nothing owns it yet.
 *
 * ONE balancer serves the WHOLE keel, not one per member. It binds a fixed
 * port (`BALANCER_PORT`), so whichever member installs the service first wins
 * and every later member's probe finds it already up and does nothing. That is
 * what makes this safe to run from every member's install.
 *
 * Nothing did this before: `check/ai-balancer-is-supervised.mts` reported an
 * unsupervised proxy and named the fix, but no install path ever ran it, so a
 * machine that never typed the command by hand had no balancer at all.
 *
 * Spawned and fail-soft. A supervisor that cannot register — an unsupported
 * platform, a locked-down host — is a degraded convenience, never a reason an
 * install fails.
 */
export async function ensureBalancerSupervised(): Promise<void> {
  try {
    const { serviceIsInstalled } = await import('./ai/balancer/service.mts')
    if (serviceIsInstalled()) {
      return
    }
  } catch {
    return
  }
  await run('ai-balancer:service', 'node', [
    'scripts/vowen/ai/balancer/service.mts',
    'install',
  ])
}

/**
 * Probe the security layer and repair what a cheap check proves broken.
 *
 * FAIL-SOFT, like `projectHarnessSurfaces` above: a repair that cannot run is
 * a degraded convenience, never a reason an install fails. Each repair prints
 * what it found, so a silent rot becomes one visible line at install time.
 */
/**
 * Seed the offload tier aliases into an opted-in repo's settings.local.json.
 *
 * FAIL-SOFT, like the projections above: the model-fallback hook persists
 * routing per-repo and only heals a tier already on a managed value, so a
 * freshly opted-in repo needs its ideal aliases written once or offload never
 * engages. Non-clobbering and opt-in gated; a connectors repo is a clean skip.
 */
export function setupBalancerAliasesNow(): void {
  try {
    const seeded = setupBalancerAliases(REPO_ROOT)
    if (seeded.length > 0) {
      logger.log(
        `prepare: seeded ${String(seeded.length)} balancer alias(es) into .claude/settings.local.json.`,
      )
    }
  } catch (error) {
    logger.warn(`prepare: balancer alias seed skipped — ${errorMessage(error)}`)
  }
}

/**
 * Host-level client config, so CI and non-macOS hosts are skipped.
 */
export async function applyHostClientConfigNow(): Promise<void> {
  if (isCI()) {
    return
  }
  try {
    hardenClaudeConfig()
  } catch (error) {
    logger.warn(`prepare: Claude config skipped — ${errorMessage(error)}`)
  }
  if (process.platform !== 'darwin') {
    return
  }
  try {
    const outcomes = await applyIterm2Preferences({ spec: readIterm2Spec() })
    const changed = outcomes.filter(outcome => outcome.changed).length
    if (changed > 0) {
      logger.log(`prepare: set ${String(changed)} iTerm2 preference(s).`)
    }
  } catch (error) {
    logger.warn(`prepare: iTerm2 preferences skipped — ${errorMessage(error)}`)
  }
}

export async function healSecurityLayerNow(): Promise<void> {
  try {
    const findings = resolveSelfHealFindings({
      repoRoot: REPO_ROOT,
      ...selfHealPaths(getUserHomeDir()),
    })
    for (let i = 0, { length } = findings; i < length; i += 1) {
      logger.warn(`self-heal: ${findings[i]!.detail}`)
    }
    await healSecurityLayer(findings, run)
  } catch (e) {
    logger.warn(`self-heal: skipped — ${errorMessage(e)}`)
  }
}

export async function main(): Promise<void> {
  try {
    activateManagedPnpm({ ci: isCI() })
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ERR_MANAGED_PNPM_SETUP_REQUIRED'
    ) {
      throw error
    }
    const binary = installPnpm()
    refreshPnpmShim(binary)
    activateManagedPnpm({ ci: isCI() })
  }
  // Bake the generated constant modules FIRST, before anything imports them.
  // Both are gitignored build outputs that consumers import statically, so a
  // fresh checkout has nothing to resolve: CI's test job never runs the
  // snapshot build, and every suite reaching estimate-ai-cost died at resolve
  // with ERR_MODULE_NOT_FOUND. `prepare` runs on every install, which is the
  // earliest point that covers CI and a local clone alike.
  //
  // Cheap and idempotent. Each is a pure function of a file already in the
  // tree, so re-running writes identical bytes.
  bakePricingModule()
  bakePackVersion()
  // Probe whether a newer keel-pack exists, at most once per TTL window. A
  // stale pin means stale hooks, checks, and scripts, and nothing reported it:
  // the cascade emits `bundle_pin_stale`, but only when somebody runs it, so a
  // member could sit weeks behind and look healthy. Read-only (`--status`
  // never mutates), and fail-open — a freshness probe must never be why an
  // install breaks.
  probePackFreshness(REPO_ROOT)
  // Project the harness adapters and the MCP client configs, for the same
  // reason and on the same terms as the bakes above: each is a pure function of
  // a file already in the tree, so re-running writes identical bytes.
  //
  // Measured: nothing invoked either generator. No setup, prepare, or check
  // step named them, so `.opencode/plugins/`, `AGENTS.md`, `.cursor/`,
  // `.kiro/`, `.windsurf/`, `.clinerules/`, and `.codex/` existed only in a
  // checkout where somebody had run the generators by hand. A fresh clone got
  // a Claude-only repo and no error saying so.
  //
  // FAIL-SOFT. A projection is a convenience for other harnesses; losing it
  // must never fail an install the way a missing git hook would.
  projectHarnessSurfaces()
  try {
    const repaired = healCodexPluginHooks(
      getEnvValue('CODEX_HOME') || path.join(getUserHomeDir(), '.codex'),
    )
    if (repaired > 0) {
      logger.log(
        `prepare: repaired ${String(repaired)} Codex plugin hook file(s).`,
      )
    }
  } catch (error) {
    logger.warn(`prepare: Codex plugin hooks skipped — ${errorMessage(error)}`)
  }
  // The oxlint plugin bundle is a gitignored build output that `lint` loads by
  // path, so a fresh clone has nothing to load. Measured twice: its absence
  // surfaced later as `Failed to load JS plugin` mid-push, which reads as a
  // lint failure rather than a missing artifact.
  //
  // Only when MISSING. Rebuilding on every pnpm invocation would pay a bundler
  // run for a file that is already correct, and prepare runs constantly.
  // Spawned, not imported: the builder reads process.argv, so an in-process
  // call would inherit prepare's flags and could check instead of build.
  if (!existsSync(OXLINT_PLUGIN_BUNDLE_PATH)) {
    await run('build:oxlint-bundle', 'node', [
      'scripts/vowen/build/oxlint-bundle.mts',
    ])
  }
  const ok = await run('install-git-hooks', 'node', [
    'scripts/vowen/install-git-hooks.mts',
  ])
  if (!ok) {
    process.exitCode = 1
    return
  }
  if (!(await reconcileHookDispatch())) {
    process.exitCode = 1
    return
  }
  // AFTER the hooks. The hooks are this repo's guardrails and a balancer
  // service is a convenience, so the guardrails go in first.
  //
  // This used to sit ahead of the installer and looked harmless, because the
  // step self-suppressed: it imports the service module inside a try, and the
  // import threw on a path the subject-directory move had relocated, so the
  // catch returned early every time. Repairing that import restored a spawn
  // nobody had seen run, ahead of the installer.
  await ensureBalancerSupervised()
  // Seed the per-repo offload aliases so an opted-in repo routes from the first
  // session. Cheap, idempotent, opt-in gated, and fail-soft.
  setupBalancerAliasesNow()
  await applyHostClientConfigNow()
  // The security layer, on the same terms as the steps above: cheap probes,
  // repair only what is proven broken, and never fail the install over one.
  // Each piece here is installed once by a `setup:*` step and then rots
  // silently — an unregistered URL handler swallows a click, a GC'd _dlx store
  // leaves the sfw handle dangling, and a missing CA reads as a network fault.
  if (!isCI()) {
    await healSecurityLayerNow()
  }
  await checkBrowserBridgeDuringPrepare()
  if (isCI()) {
    return
  }
  // Rebuild ONLY when this checkout dispatches through the launcher and that
  // launcher is unusable. The snapshot build is a bundle plus a ~17 MB blob
  // plus a C compile; paying that on every install would be worse than the
  // problem. A bundle-only member never reaches here, and hook-snapshot.mts
  // self-skips there anyway.
  let settings: ClaudeSettings
  try {
    settings = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as ClaudeSettings
  } catch {
    // Absent or malformed settings: the settings-schema check owns that, and
    // there is no launcher wiring to repair either way.
    return
  }
  if (!dispatchesThroughLauncher(settings) || !launcherIsBroken(DISPATCH_DIR)) {
    return
  }
  logger.log(
    'prepare: settings.json dispatches through the hook launcher, which is missing or stale — rebuilding it.',
  )
  // Non-fatal. A machine without a C toolchain still gets working hooks
  // through the compile-cache baseline, so a failed rebuild must not fail the
  // install.
  await run('setup:hook-snapshot', 'node', [
    'scripts/vowen/setup/hook-snapshot.mts',
    '--wire-launcher',
  ])
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the post-install prepare steps (installs the keel git hooks)',
  help: 'Usage: node scripts/vowen/prepare.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
