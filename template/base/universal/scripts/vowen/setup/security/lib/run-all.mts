// CLI orchestration for `node installers.mts` direct invocation — runs every
// tool installer, then prints a summary table. Lives in its own file because
// installers.mts is at the 500-line soft cap; this is the "drive every
// installer + report" phase, not a tool installer itself.

import process from 'node:process'

import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'

import {
  findApiToken,
  setupJactionlint,
  setupAgentShield,
  setupOpengrep,
  setupSfw,
  setupSkillSpector,
  setupTrivy,
  setupTrufflehog,
  setupUv,
  setupZizmor,
} from './installers.mts'

const logger = getScriptLogger()

// Width the summary pads every `<label>:` to, so the statuses line up.
const STATUS_COLUMN = 15

// What a required tool prints when it isn't ready.
const FAILED = 'FAILED'

interface ToolOutcome {
  // The name as the summary prints it, colon included.
  readonly label: string
  // What to print instead of `ready`.
  readonly notReadyText: string
  readonly ok: boolean
  // False for an opt-in tool: its absence never fails the umbrella run.
  readonly required: boolean
}

/**
 * Run every installer and return one outcome per tool, in summary order.
 *
 * AgentShield, Zizmor and SFW run first and in sequence — each prints its own
 * progress block, and SFW needs the API token the run resolved. The rest go in
 * parallel: they share no state, and a failure in any one of them is non-fatal
 * (the socket-basics workflow degrades cleanly when a scanner is absent).
 */
async function installEveryTool(): Promise<ToolOutcome[]> {
  const apiToken = await findApiToken()

  const agentshieldOk = await setupAgentShield()
  logger.log('')
  const zizmorOk = await setupZizmor()
  logger.log('')
  const sfwOk = await setupSfw(apiToken)
  logger.log('')
  const uvOk = await setupUv()
  logger.log('')
  const {
    0: jactionlintOk,
    1: opengrepOk,
    2: skillspectorOk,
    3: trivyOk,
    4: trufflehogOk,
  } = await Promise.all([
    setupJactionlint(),
    setupOpengrep(),
    setupSkillSpector(),
    setupTrivy(),
    setupTrufflehog(),
  ])
  logger.log('')

  return [
    {
      label: 'jactionlint:',
      notReadyText: FAILED,
      ok: jactionlintOk,
      required: true,
    },
    {
      label: 'AgentShield:',
      notReadyText: 'NOT AVAILABLE',
      ok: agentshieldOk,
      required: true,
    },
    {
      label: 'OpenGrep:',
      notReadyText: FAILED,
      ok: opengrepOk,
      required: true,
    },
    { label: 'SFW:', notReadyText: FAILED, ok: sfwOk, required: true },
    {
      label: 'SkillSpector:',
      notReadyText: FAILED,
      ok: skillspectorOk,
      required: true,
    },
    { label: 'Trivy:', notReadyText: FAILED, ok: trivyOk, required: true },
    {
      label: 'TruffleHog:',
      notReadyText: FAILED,
      ok: trufflehogOk,
      required: true,
    },
    { label: 'uv:', notReadyText: FAILED, ok: uvOk, required: true },
    { label: 'Zizmor:', notReadyText: FAILED, ok: zizmorOk, required: true },
  ]
}

/**
 * Print the summary table and the run verdict. Only a required tool can flip
 * the verdict to "not available".
 */
function logToolSummary(outcomes: readonly ToolOutcome[]): void {
  logger.log('=== Summary ===')
  for (const outcome of outcomes) {
    const status = outcome.ok ? 'ready' : outcome.notReadyText
    logger.log(`${outcome.label.padEnd(STATUS_COLUMN)}${status}`)
  }
  if (outcomes.every(o => o.ok || !o.required)) {
    logger.log('')
    logger.log('All security tools ready.')
    return
  }
  logger.error('')
  logger.warn('Some tools not available. See above.')
}

export async function runSetupAll(): Promise<void> {
  logger.log('Setting up Keel security tools…')
  logger.log('')
  const outcomes = await installEveryTool()
  logToolSummary(outcomes)
  if (outcomes.some(outcome => outcome.required && !outcome.ok)) {
    process.exitCode = 1
  }
}
