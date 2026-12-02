#!/usr/bin/env node
/**
 * @file Install-only entry point for AgentShield + zizmor — the two
 *   claude-config / GitHub-Actions scanners. Slim leaf of the
 *   `setup-security-tools` umbrella. Run via: node
 *   .claude/hooks/vowen/setup-claude-scanners/install.mts For the full setup
 *   (firewall + scanners + socket-basics + misc), use `node
 *   .vowen/scripts/setup/security/tools.mts`.
 *
 * @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
 *   User-invoked install-only entry, never dispatched, so its deferred
 *   `import()` runs under a normal node process with a dynamic-import
 *   callback.
 */

import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { errorMessage } from '../_shared/runtime-util.mts'
import { getDefaultLogger } from '../_shared/runtime-util.mts'

import {
  installExitCode,
  summaryLines,
} from '../../../../../../.vowen/scripts/setup/security/lib/install-summary.mts'

import type { ToolOutcome } from '../../../../../../.vowen/scripts/setup/security/lib/install-summary.mts'

const logger = getDefaultLogger()

export interface ScannerResults {
  readonly agentshield: boolean
  readonly zizmor: boolean
}

/**
 * The operator-facing outcome for each scanner this leaf installs.
 *
 * AgentShield says NOT AVAILABLE rather than FAILED: it has no upstream binary
 * for every platform, so its absence is a platform fact rather than a broken
 * install, and flattening the two would tell the operator to go fix something
 * that is working as designed.
 */
export function scannerOutcomes(results: ScannerResults): ToolOutcome[] {
  return [
    {
      failText: 'NOT AVAILABLE',
      label: 'AgentShield',
      ok: results.agentshield,
    },
    { label: 'Zizmor', ok: results.zizmor },
  ]
}

export async function main(): Promise<void> {
  try {
    await runInstall()
  } catch (e) {
    // The catch lives HERE, not in the entry guard, so a test calling
    // main() exercises the same failure path a direct run does.
    logger.error(`setup-claude-scanners install: ${errorMessage(e)}`)
    process.exitCode = 1
  }
}

async function runInstall(): Promise<void> {
  logger.log('Claude scanners — install / verify')
  logger.log('')

  const { setupAgentShield, setupZizmor } =
    (await import('../../../../../../.vowen/scripts/setup/security/lib/installers.mts')) as {
      setupAgentShield: () => Promise<boolean>
      setupZizmor: () => Promise<boolean>
    }

  const agentshield = await setupAgentShield()
  logger.log('')
  const zizmor = await setupZizmor()
  logger.log('')

  const outcomes = scannerOutcomes({ agentshield, zizmor })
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
