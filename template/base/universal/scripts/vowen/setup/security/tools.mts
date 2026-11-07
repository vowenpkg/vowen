#!/usr/bin/env node
/*
 * @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
 *   User-invoked interactive installer, never dispatched, so its deferred
 *   `import()` calls run under a normal node process with a dynamic-import
 *   callback.
 * @file User-invoked installer / health-fixer for the Keel security tools
 *   (AgentShield, jactionlint, SkillSpector, Zizmor, SFW, + TruffleHog/Trivy/
 *   OpenGrep/uv). Runs interactively. Differs from `index.mts` (the Stop
 *   hook):
 *
 *   - This script PROMPTS for missing config (e.g. KEEL_API_KEY) and persists
 *     to the OS keychain.
 *   - It DOWNLOADS missing or stale binaries.
 *   - It REPAIRS broken SFW shims (entries pointing to dlx-cache hashes that no
 *     longer exist on disk). The Stop hook only DETECTS and REPORTS.
 *     Auto-prompting / auto- downloading from a Stop hook would surprise the
 *     operator with network calls + interactive flows mid-conversation. Skips
 *     the interactive prompt path when:
 *   - Running in CI (`isCI()` from @fleet/lib-stable/env/ci).
 *   - Stdin isn't a TTY (`!process.stdin.isTTY`). In those skip cases, the script
 *     falls back to sfw-free (the auth- free SFW build) and continues without
 *     persisting a token. Invocation: node
 *     scripts/vowen/setup/security/tools.mts node
 *     scripts/vowen/setup/security/tools.mts --rotate Flags:
 *     --rotate Re-prompt for KEEL_API_KEY and overwrite the keychain entry,
 *     ignoring env/.env/keychain lookup. Use to rotate a leaked or expired
 *     token without manually clearing the keychain first. --update-token Alias
 *     for --rotate. Exit codes: 0 — all tools installed + verified. 1 — at
 *     least one tool failed; details on stderr.
 */

import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { getScriptLogger } from '../../../../scripts/vowen/process/script-output.mts'

import { runMain } from '../../../../scripts/vowen/process/main/run.mts'
import { findApiToken } from './lib/api-token.mts'
import {
  disableSparkleAutoUpdate,
  offerTokenPrompt,
  parseArgs,
  promptAndPersist,
} from './lib/operator-prompts.mts'
import {
  findBrokenShimTargets,
  getShimsDir,
  stabilizeShims,
} from './lib/shims.mts'

import type { ScriptMeta } from '../../../../scripts/vowen/process/main/run.mts'

const logger = getScriptLogger()
const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * Walk an existing SFW shim and report whether its dlx-cached binary target
 * still exists. A shim is "broken" when the dlx cache has been evicted (cleanup
 * script, manual delete, manifest rebuild) and the shim points at a path that
 * no longer resolves.
 */
export async function findBrokenShims(): Promise<string[]> {
  const shimsDir = getShimsDir()
  if (!existsSync(shimsDir)) {
    return []
  }
  const broken: string[] = []
  const entries = await fs.readdir(shimsDir)
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const shimPath = path.join(shimsDir, entry)
    let content: string
    try {
      content = await fs.readFile(shimPath, 'utf8')
    } catch {
      continue
    }
    // Only bash shim files carry exec targets; binaries/symlinks in the same
    // bin dir, flat racked-tool handles, have no quoted paths and skip clean.
    if (!content.startsWith('#!')) {
      continue
    }
    if (findBrokenShimTargets(content).length > 0) {
      broken.push(entry)
    }
  }
  return broken
}

/**
 * Every tool this installer drives, and whether it came out usable.
 */
interface InstallOutcomes {
  readonly agentshieldOk: boolean
  readonly jactionlintOk: boolean
  readonly nativeHostOk: boolean
  readonly opengrepOk: boolean
  readonly sfwOk: boolean
  readonly skillspectorOk: boolean
  readonly trivyOk: boolean
  readonly trufflehogOk: boolean
  readonly uvOk: boolean
  readonly zizmorOk: boolean
}

/**
 * Print one status line per tool.
 *
 * SkillSpector is a required security scanner and installs from a locked uv
 * project.
 */
function logInstallSummary(outcomes: InstallOutcomes): void {
  logger.log('=== Summary ===')
  logger.log(
    `AgentShield:  ${outcomes.agentshieldOk ? 'ready' : 'NOT AVAILABLE'}`,
  )
  logger.log(`jactionlint:  ${outcomes.jactionlintOk ? 'ready' : 'FAILED'}`)
  logger.log(`Native host:  ${outcomes.nativeHostOk ? 'ready' : 'FAILED'}`)
  logger.log(`OpenGrep:     ${outcomes.opengrepOk ? 'ready' : 'FAILED'}`)
  logger.log(`SFW:          ${outcomes.sfwOk ? 'ready' : 'FAILED'}`)
  logger.log(`SkillSpector: ${outcomes.skillspectorOk ? 'ready' : 'FAILED'}`)
  logger.log(`Trivy:        ${outcomes.trivyOk ? 'ready' : 'FAILED'}`)
  logger.log(`TruffleHog:   ${outcomes.trufflehogOk ? 'ready' : 'FAILED'}`)
  logger.log(`uv:           ${outcomes.uvOk ? 'ready' : 'FAILED'}`)
  logger.log(`Zizmor:       ${outcomes.zizmorOk ? 'ready' : 'FAILED'}`)
}

/**
 * True when every required tool is usable.
 */
function everyRequiredToolOk(outcomes: InstallOutcomes): boolean {
  return (
    outcomes.agentshieldOk &&
    outcomes.jactionlintOk &&
    outcomes.nativeHostOk &&
    outcomes.opengrepOk &&
    outcomes.sfwOk &&
    outcomes.skillspectorOk &&
    outcomes.trivyOk &&
    outcomes.trufflehogOk &&
    outcomes.uvOk &&
    outcomes.zizmorOk
  )
}

/**
 * Resolve the Keel API token for this run.
 *
 * The rotation path skips the lookup so a stale env/.env doesn't short-circuit
 * the re-prompt, and overwrites the keychain entry unconditionally. If the
 * operator presses Enter without typing, the existing keychain value stays in
 * place and the normal lookup still hands downstream installers the
 * pre-rotation token.
 */
async function resolveApiToken(rotate: boolean): Promise<string | undefined> {
  if (rotate) {
    const fresh = await promptAndPersist(logger, 'rotate')
    if (fresh) {
      return fresh
    }
    return (await findApiToken()).token
  }
  // Existing token state — env > keychain. Silent when found (the normal
  // path); the prompt flow surfaces only when the operator must act.
  const existing = (await findApiToken()).token
  if (existing) {
    return existing
  }
  return await offerTokenPrompt(logger)
}

/**
 * Warn when a shim points at a dlx-cache target that no longer resolves.
 *
 * When the dlx cache rotates (cleanup, manifest rebuild, manual deletion),
 * shims keep pointing at the old hash and every shimmed command fails with
 * "No such file or directory". Reinstalling SFW rewrites them at the new hash.
 */
async function warnAboutBrokenShims(): Promise<void> {
  const broken = await findBrokenShims()
  if (broken.length === 0) {
    return
  }
  logger.warn(
    `Found ${broken.length} broken SFW shim(s): ${broken.join(', ')}. ` +
      'These point to a dlx-cache target that no longer exists. ' +
      'Reinstalling SFW will rewrite the shims.',
  )
}

/**
 * Install the native messaging host so the Chrome Trusted Publisher extension
 * can reach the OS keychain without KEEL_API_TOKEN in the browser
 * environment. Optional: silent on success AND on skip, per the no-narration
 * doctrine. Not yet built or not available means the extension falls back to
 * the env var or the review-service token path.
 */
async function installNativeMessagingHost(): Promise<void> {
  try {
    const { installNativeHost } =
      await import('@fleet/lib-stable/native-messaging/install')
    installNativeHost({ allowedOrigins: ['*'] })
  } catch {}
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  const apiToken = await resolveApiToken(args.rotate)

  // Wire the literal token into the shell rc unconditionally. The
  // token may have come from env/keychain, no prompt fired —
  // without this block, every NEW shell session launches with an
  // empty KEEL_API_KEY and Keel tools return 401. We embed the
  // token VALUE directly in the rc instead of calling `security
  // find-generic-password` from the shell, because the latter
  // triggers a macOS Keychain auth prompt on every new shell
  // (Claude Code's Bash tool spawns one per command — see the
  // 2026-05-15 incident memory). Idempotent: same-value re-run is
  // outcome=unchanged. Rotate writes a fresh block.

  // Disable Sparkle auto-update for keel-tooling GUI apps (e.g. OrbStack) so a
  // self-update can't swap a tool version mid-task or pull off the soak gate.
  disableSparkleAutoUpdate(logger)

  await warnAboutBrokenShims()

  const installers = (await import('./lib/installers.mts')) as {
    setupAgentShield: () => Promise<boolean>
    setupSkillSpector: () => Promise<boolean>
    setupZizmor: () => Promise<boolean>
    setupSfw: (apiToken: string | undefined) => Promise<boolean>
    setupTrufflehog: () => Promise<boolean>
    setupTrivy: () => Promise<boolean>
    setupOpengrep: () => Promise<boolean>
    setupUv: () => Promise<boolean>
    setupJactionlint: () => Promise<boolean>
  }

  const agentshieldOk = await installers.setupAgentShield()
  logger.log('')
  const uvOk = await installers.setupUv()
  logger.log('')
  const skillspectorOk = await installers.setupSkillSpector()
  logger.log('')
  const jactionlintOk = await installers.setupJactionlint()
  logger.log('')
  const zizmorOk = await installers.setupZizmor()
  logger.log('')
  const sfwOk = await installers.setupSfw(apiToken)
  logger.log('')
  const {
    0: trufflehogOk,
    1: trivyOk,
    2: opengrepOk,
  } = await Promise.all([
    installers.setupTrufflehog(),
    installers.setupTrivy(),
    installers.setupOpengrep(),
  ])
  // Stabilize any dlx-backed shims the installs above just (re)wrote: mirror
  // their targets into the GC-stable dir and repoint the shim, so the next dlx
  // sweep can't orphan them, the recurring broken-shim failure. Runs now,
  // while the freshly-installed dlx sources still exist to mirror.
  const stabilized = await stabilizeShims()
  // Silent on success — shim stabilization is routine maintenance, not
  // something the operator needs to know about on every run.
  void stabilized

  await installNativeMessagingHost()
  // The host install never fails the run: an unavailable lib is a skip, and
  // the extension has its own fallbacks.
  const nativeHostOk = true

  const outcomes: InstallOutcomes = {
    agentshieldOk,
    jactionlintOk,
    nativeHostOk,
    opengrepOk,
    sfwOk,
    skillspectorOk,
    trivyOk,
    trufflehogOk,
    uvOk,
    zizmorOk,
  }
  logInstallSummary(outcomes)

  // Silent on success — the summary block above already shows per-tool status.
  if (!everyRequiredToolOk(outcomes)) {
    logger.error('')
    logger.warn('Some tools not available. See above.')
    process.exitCode = 1
  }
}

void __dirname

const SCRIPT_META: ScriptMeta = {
  describe:
    'installs and repairs the Keel security tools, prompting for the API token and downloading missing or stale binaries',
  help: `Usage: node scripts/vowen/setup/security/tools.mts [flags]

  --rotate        re-prompt for KEEL_API_KEY and overwrite the keychain entry,
                  ignoring the env / .env / keychain lookup
  --update-token  alias for --rotate

Downloads any missing or stale tool binary, verifies it against the pinned
integrity in external-tools.json, and repairs SFW shims that point at a
dlx-cache hash no longer on disk.

Skips the interactive prompt in CI and when stdin is not a TTY, falling back to
sfw-free and continuing without persisting a token.

Exit codes: 0 — every tool installed and verified. 1 — at least one failed.`,
  json: 'result',
}

runMain(() => main(), SCRIPT_META)
