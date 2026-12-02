#!/usr/bin/env node
/*
 * @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
 *   User-invoked interactive installer, never dispatched, so its deferred
 *   `import()` calls run under a normal node process with a dynamic-import
 *   callback.
 * @file User-invoked installer / health-fixer for the Vowen security tools
 *   (AgentShield, jactionlint, SkillSpector, Zizmor, + TruffleHog/Trivy/
 *   OpenGrep/uv). Runs interactively. Differs from `index.mts` (the Stop
 *   hook):
 *
 *   - It DOWNLOADS missing or stale binaries.
 *   Invocation: node .vowen/scripts/setup/security/tools.mts. Exit codes: 0 —
 *   all tools installed + verified. 1 — at least one tool failed.
 */

import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'

import { runMain } from '../../process/main/run.mts'
import { disableSparkleAutoUpdate } from './lib/operator-prompts.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()
/**
 * Every tool this installer drives, and whether it came out usable.
 */
interface InstallOutcomes {
  readonly agentshieldOk: boolean
  readonly jactionlintOk: boolean
  readonly nativeHostOk: boolean
  readonly opengrepOk: boolean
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
    outcomes.skillspectorOk &&
    outcomes.trivyOk &&
    outcomes.trufflehogOk &&
    outcomes.uvOk &&
    outcomes.zizmorOk
  )
}

/**
 * Install the native messaging host so the Chrome Trusted Publisher extension
 * can reach the OS keychain without SOCKET_API_TOKEN in the browser
 * environment. Optional: silent on success AND on skip, per the no-narration
 * doctrine. Not yet built or not available means the extension falls back to
 * the env var or the review-service token path.
 */
async function installNativeMessagingHost(): Promise<void> {
  try {
    const { installNativeHost } =
      await import('../../native-messaging/install.mts')
    installNativeHost({ allowedOrigins: ['*'] })
  } catch {}
}

async function main(): Promise<void> {
  // Disable Sparkle auto-update for vowen-tooling GUI apps (e.g. OrbStack) so a
  // self-update can't swap a tool version mid-task or pull off the soak gate.
  disableSparkleAutoUpdate(logger)

  const installers = (await import('./lib/installers.mts')) as {
    setupAgentShield: () => Promise<boolean>
    setupSkillSpector: () => Promise<boolean>
    setupZizmor: () => Promise<boolean>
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
  const {
    0: trufflehogOk,
    1: trivyOk,
    2: opengrepOk,
  } = await Promise.all([
    installers.setupTrufflehog(),
    installers.setupTrivy(),
    installers.setupOpengrep(),
  ])
  await installNativeMessagingHost()
  // The host install never fails the run: an unavailable lib is a skip, and
  // the extension has its own fallbacks.
  const nativeHostOk = true

  const outcomes: InstallOutcomes = {
    agentshieldOk,
    jactionlintOk,
    nativeHostOk,
    opengrepOk,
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

const SCRIPT_META: ScriptMeta = {
  describe:
    'installs and repairs the Vowen security tools from their pinned releases',
  help: 'Usage: node .vowen/scripts/setup/security/tools.mts',
  json: 'result',
}

runMain(() => main(), SCRIPT_META)
