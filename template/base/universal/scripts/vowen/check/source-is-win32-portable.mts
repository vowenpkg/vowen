#!/usr/bin/env node
/*
 * @file Keel check — source stays win32-portable.
 *
 *   Usage: node scripts/vowen/check/source-is-win32-portable.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import {
  TECH_DEBT_VIOLATION_LIMIT,
  techDebtDisposition,
} from '../constants/tech-debt.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { scanRepo } from './source-is-win32-portable/scan.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export * from './source-is-win32-portable/scan.mts'

const logger = getScriptLogger()

export { TECH_DEBT_VIOLATION_LIMIT, techDebtDisposition }

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const hits = scanRepo(REPO_ROOT)
  const hardHits = hits.filter(hit => hit.rule !== 'platform-literal')
  const debtHits = hits.filter(hit => hit.rule === 'platform-literal')
  if (hits.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[source-is-win32-portable] no .cmd-shim, url-pathname, or platform-literal findings.',
      )
    }
    return
  }
  if (hardHits.length > 0) {
    logger.error(
      `[source-is-win32-portable] ${hardHits.length} correctness finding(s) block:`,
    )
    process.exitCode = 1
    for (let i = 0, { length } = hardHits; i < length; i += 1) {
      const hit = hardHits[i]!
      logger.substep(`${hit.file}:${hit.line} [${hit.rule}] ${hit.snippet}`)
    }
  }
  if (
    debtHits.length > 0 &&
    techDebtDisposition(debtHits.length) === 'warning'
  ) {
    logger.log(
      `[source-is-win32-portable] ${debtHits.length} platform-literal style finding(s) — warning below the ${TECH_DEBT_VIOLATION_LIMIT}-finding block limit:`,
    )
    for (let i = 0, { length } = debtHits; i < length; i += 1) {
      const hit = debtHits[i]!
      logger.substep(`${hit.file}:${hit.line} [${hit.rule}] ${hit.snippet}`)
    }
  } else if (debtHits.length > 0) {
    logger.error(
      `[source-is-win32-portable] ${debtHits.length} platform-literal style finding(s) — tech-debt violation limit ${TECH_DEBT_VIOLATION_LIMIT} reached:`,
    )
    process.exitCode = 1
    for (let i = 0, { length } = debtHits; i < length; i += 1) {
      const hit = debtHits[i]!
      logger.substep(`${hit.file}:${hit.line} [${hit.rule}] ${hit.snippet}`)
    }
  }
  logger.log('')
  logger.log('Each class shipped a real Win32-specific CI failure, failing')
  logger.log('OPEN (skipped gate / silent allow / "flake"). Fixes:')
  logger.group()
  logger.substep(
    'cmd-shim: shell: isWin32 (constants/platform); and prefer async lib `spawn` over `spawnSync` where the caller can await (code-style.md: sync only for CLI bootstrap / hot loops)',
  )
  logger.substep('url-pathname: fileURLToPath(new URL(…)) over .pathname')
  logger.substep('platform-literal: isWin32 over the literal')
  logger.substep(
    'spawn-timeout: spawnTimeoutMs(<ms>) for a local spawn; a network spawn keeps its raw timeout + a `// win-timeout: network` note',
  )
  logger.groupEnd()
  logger.log('Catalog: docs/vowen/agents.md/windows-gotchas.md')
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'checks source files for known Win32 portability hazards',
  help: `Usage: node scripts/vowen/check/source-is-win32-portable.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
