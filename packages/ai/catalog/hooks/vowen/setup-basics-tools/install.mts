#!/usr/bin/env node
/**
 * @file Install-only entry point for the socket-basics workflow stack:
 *   TruffleHog, secrets scanner, Trivy (vuln/SBOM scanner), OpenGrep (SAST),
 *   and uv, Python package manager bootstrap. Slim leaf of the
 *   `setup-security-tools` umbrella. Run via: node
 *   .claude/hooks/vowen/setup-basics-tools/install.mts For the full setup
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

export interface BasicsResults {
  readonly opengrep: boolean
  readonly trivy: boolean
  readonly trufflehog: boolean
  readonly uv: boolean
}

/**
 * The operator-facing outcome for each tool this leaf installs. Pure, so the
 * labels and the pass/fail mapping are testable without installing anything.
 */
export function basicsOutcomes(results: BasicsResults): ToolOutcome[] {
  return [
    { label: 'OpenGrep', ok: results.opengrep },
    { label: 'Trivy', ok: results.trivy },
    { label: 'TruffleHog', ok: results.trufflehog },
    { label: 'uv', ok: results.uv },
  ]
}

export async function main(): Promise<void> {
  try {
    await runInstall()
  } catch (e) {
    // The catch lives HERE, not in the entry guard, so a test calling
    // main() exercises the same failure path a direct run does.
    logger.error(`setup-basics-tools install: ${errorMessage(e)}`)
    process.exitCode = 1
  }
}

async function runInstall(): Promise<void> {
  logger.log('socket-basics tools — install / verify')
  logger.log('')

  const { setupTrufflehog, setupTrivy, setupOpengrep, setupUv } =
    (await import('../../../../../../.vowen/scripts/setup/security/lib/installers.mts')) as {
      setupTrufflehog: () => Promise<boolean>
      setupTrivy: () => Promise<boolean>
      setupOpengrep: () => Promise<boolean>
      setupUv: () => Promise<boolean>
    }

  const {
    0: trufflehog,
    1: trivy,
    2: opengrep,
    3: uv,
  } = await Promise.all([
    setupTrufflehog(),
    setupTrivy(),
    setupOpengrep(),
    setupUv(),
  ])
  logger.log('')

  const outcomes = basicsOutcomes({ opengrep, trivy, trufflehog, uv })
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
