#!/usr/bin/env node
/*
 * @file prepare lifecycle orchestrator. Runs after `pnpm install` completes.
 *   Kept as a script (not inline in package.json) so it can be tested, linted,
 *   and updated by the vowen sync. Steps:
 *
 *   1. Install vowen git hooks.
 *   2. Rebuild the V8 hook snapshot when this checkout's settings.json points
 *      at the native launcher but the launcher or its blob is missing.
 *
 *   Usage: node .vowen/scripts/prepare.mts
 */

import { scriptStdio } from './process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { isCI } from './env/ci.mts'
import { errorMessage } from './errors/message.mts'
import { getScriptLogger } from './process/script-output.mts'

import { getUserHomeDir } from './paths/runtime.mts'
import { spawn } from './process/child-process.mts'
import { spawnWithRetry } from './process/spawn-with-retry.mts'

import {
  dispatchManifestIsCurrent,
  dispatchTableIsCurrent,
} from './check/dispatch-table-is-current.mts'

import { bakePackVersion } from './gen/vowen-pack-version.mts'
import { writeSkillsMirror } from './gen/agents-skills-mirror.mts'
import { writeAllAdapters } from './gen/harness-adapters.mts'
import { bakePricingModule } from './gen/model-pricing-module.mts'
import { writeCodexHookConfig, writeMcpClientConfigs } from './mcp/config.mts'
import { hasVowenHookSource } from './member/vowen-source-present.mts'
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
import { activateManagedPnpm } from './setup/lib/pnpm-path.mts'
import { installPnpm } from './setup/lib/install-pnpm.mts'
import { refreshPnpmShim } from './setup/vpg/tools.mts'

import type { ScriptMeta } from './process/main/run.mts'
import { getEnvValue } from './env/rewire.mts'

const SETTINGS_PATH = path.join(REPO_ROOT, '.claude/settings.json')

const logger = getScriptLogger()

export async function reconcileHookDispatch(): Promise<boolean> {
  if (!hasVowenHookSource(REPO_ROOT)) {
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
    ['.vowen/scripts/build/hook-bundle.mts'],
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
 * ONE balancer serves the WHOLE vowen, not one per member. It binds a fixed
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
    const { serviceIsInstalled } =
      await import('./ai/balancer/service/index.mts')
    if (serviceIsInstalled()) {
      return
    }
  } catch {
    return
  }
  await run('ai-balancer:service', 'node', [
    '.vowen/scripts/ai/balancer/service/index.mts',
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
  // Probe whether a newer vowen-pack exists, at most once per TTL window. A
  // stale pin means stale hooks, checks, and scripts, and nothing reported it:
  // the sync emits `bundle_pin_stale`, but only when somebody runs it, so a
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
      '.vowen/scripts/build/oxlint-bundle.mts',
    ])
  }
  const ok = await run('install-git-hooks', 'node', [
    '.vowen/scripts/install/git-hooks.mts',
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
  // The URL handler and filtered TLS bundle are probed and repaired.
  if (!isCI()) {
    await healSecurityLayerNow()
  }
  if (isCI()) {
    return
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the post-install prepare steps (installs the vowen git hooks)',
  help: 'Usage: node .vowen/scripts/prepare.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
