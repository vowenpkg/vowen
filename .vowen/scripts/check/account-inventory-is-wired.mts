import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  moduleCallsFunction,
  moduleImportsName,
} from './training-models-respect-visibility.mts'

const logger = getScriptLogger()

export interface InventoryWiringSources {
  reader: string
  snapshot: string
  options: string
}

export function inventoryWiringFindings(
  sources: InventoryWiringSources,
): string[] {
  const findings: string[] = []
  if (!moduleCallsFunction(sources.reader, 'collectAccountInventory')) {
    findings.push('read.mts must call collectAccountInventory')
  }
  if (!moduleCallsFunction(sources.snapshot, 'redactContext')) {
    findings.push('snapshot.mts must redact imported context')
  }
  if (!moduleCallsFunction(sources.snapshot, 'validateSettingsContext')) {
    findings.push('snapshot.mts must revalidate page context')
  }
  for (const name of ['parseInventorySnapshot', 'compareInventorySnapshots']) {
    if (
      !moduleImportsName(sources.options, './snapshot.mts', name) ||
      !moduleCallsFunction(sources.options, name)
    ) {
      findings.push(`options.mts must import and call ${name}`)
    }
  }
  return findings
}

export function checkInventoryWiring(repoRoot: string): string[] {
  const inventoryDir = path.join(
    repoRoot,
    'scripts',
    'vowen',
    'registry',
    'npm',
    'account',
    'inventory',
  )
  return inventoryWiringFindings({
    reader: readFileSync(path.join(inventoryDir, 'read.mts'), 'utf8'),
    snapshot: readFileSync(path.join(inventoryDir, 'snapshot.mts'), 'utf8'),
    options: readFileSync(path.join(inventoryDir, 'options.mts'), 'utf8'),
  })
}

export function main(): void {
  const findings = checkInventoryWiring(REPO_ROOT)
  if (findings.length) {
    logger.error(
      `npm inventory wiring failed in .vowen/scripts/registry/npm: ${findings.join('; ')}. Fix: restore shared collection, redaction, and validation calls.`,
    )
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks npm inventory session and snapshot wiring',
  help: 'Usage: node .vowen/scripts/check/account-inventory-is-wired.mts [--quiet]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
