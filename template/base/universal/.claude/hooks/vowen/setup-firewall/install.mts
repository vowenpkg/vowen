#!/usr/bin/env node
/**
 * @file Install-only entry point for Keel Firewall (sfw enterprise + free).
 *   Slim leaf of the setup-security-tools umbrella — for operators who want to
 *   install / refresh ONLY the firewall surface without re-running the
 *   AgentShield / zizmor / socket-basics tool installers. The actual installer
 *   code lives in
 *   `../../../../scripts/vowen/setup/security/lib/installers.mts`. point exists
 *   so operators can scope their setup precisely: node
 *   .claude/hooks/vowen/setup-firewall/install.mts For the full setup, use
 *   `node scripts/vowen/setup/security/tools.mts` which sequences this leaf
 *   alongside the others. --rotate is honored here too — re-prompts for
 *   KEEL_API_KEY and overwrites the OS keychain entry, just like the
 *   umbrella's --rotate path.
 *
 * @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
 *   User-invoked install-only entry, never dispatched, so its deferred
 *   `import()` runs under a normal node process with a dynamic-import
 *   callback.
 */

import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { findApiToken } from '../../../../scripts/vowen/setup/security/lib/api-token.mts'
import {
  offerTokenPrompt,
  parseArgs,
  promptAndPersist,
} from '../../../../scripts/vowen/setup/security/lib/operator-prompts.mts'

import {
  installExitCode,
  summaryLines,
} from '../../../../scripts/vowen/setup/security/lib/install-summary.mts'

import type { ToolOutcome } from '../../../../scripts/vowen/setup/security/lib/install-summary.mts'

const logger = getDefaultLogger()

export interface TokenInputs {
  readonly rotate: boolean
  /**
   * Token a rotate prompt just persisted, if the operator supplied one.
   */
  readonly fresh: string | undefined
  readonly lookupToken: string | undefined
  readonly lookupSource: string | undefined
}

export interface TokenDecision {
  readonly token: string | undefined
  /**
   * Line to print, or undefined when there is nothing to tell the operator.
   */
  readonly note: string | undefined
}

/**
 * Which token the run uses, and what the operator is told about where it came
 * from.
 *
 * A rotate that the operator abandons must fall back to the EXISTING token
 * rather than clearing it: losing a working key because a prompt was dismissed
 * is worse than not rotating. Pure, so each branch is testable without a
 * keychain or a prompt.
 */
export function decideToken(inputs: TokenInputs): TokenDecision {
  if (inputs.rotate && inputs.fresh) {
    return { note: undefined, token: inputs.fresh }
  }
  const token = inputs.lookupToken
  if (!token || !inputs.lookupSource) {
    return { note: undefined, token }
  }
  return {
    note: inputs.rotate
      ? `Keeping existing KEEL_API_KEY (via ${inputs.lookupSource}).`
      : `KEEL_API_KEY: found via ${inputs.lookupSource}.`,
    token,
  }
}

export function firewallOutcomes(sfwOk: boolean): ToolOutcome[] {
  return [{ label: 'SFW', ok: sfwOk }]
}

export async function main(): Promise<void> {
  try {
    await runInstall()
  } catch (e) {
    // The catch lives HERE, not in the entry guard, so a test calling main()
    // exercises the same failure path a direct run does.
    logger.error(`setup-firewall install: ${errorMessage(e)}`)
    process.exitCode = 1
  }
}

async function runInstall(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  logger.log('Keel Firewall — install / verify')
  logger.log('')

  const fresh = args.rotate
    ? await promptAndPersist(logger, 'rotate')
    : undefined
  const lookup = await findApiToken()
  const decided = decideToken({
    fresh,
    lookupSource: lookup.source,
    lookupToken: lookup.token,
    rotate: args.rotate,
  })
  if (decided.note) {
    logger.log(decided.note)
  }
  let apiToken = decided.token
  if (!apiToken && !args.rotate) {
    apiToken = await offerTokenPrompt(logger)
  }

  const { setupSfw } =
    (await import('../../../../scripts/vowen/setup/security/lib/installers.mts')) as {
      setupSfw: (apiToken: string | undefined) => Promise<boolean>
    }

  const sfwOk = await setupSfw(apiToken)
  logger.log('')
  const outcomes = firewallOutcomes(sfwOk)
  logger.log('=== Summary ===')
  for (const line of summaryLines(outcomes)) {
    logger.log(line)
  }
  process.exitCode = installExitCode(outcomes)
}

// Importable without installing anything: a test reads the pure helpers above,
// and only a direct run reaches main().
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main()
}
