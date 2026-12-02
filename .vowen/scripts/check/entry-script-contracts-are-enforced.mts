import { discoverEntryScripts } from '../entry-scripts/discovery.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { main as checkBornTested } from './entry-scripts-are-born-tested.mts'
import { main as checkFailSoft } from './entry-scripts-are-fail-soft.mts'
import { main as checkSelfDescribing } from './entry-scripts-are-self-describing.mts'
import { main as checkJson } from './entry-scripts-support-json.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { EntryScript } from '../entry-scripts/discovery.mts'

type EntryScriptCheck = (options: {
  entries?: readonly EntryScript[] | undefined
}) => number

export function main(
  options: {
    checks?: readonly EntryScriptCheck[] | undefined
    discover?: (() => EntryScript[]) | undefined
  } = {},
): number {
  const entries = (options.discover ?? discoverEntryScripts)()
  const checks = options.checks ?? [
    checkBornTested,
    checkFailSoft,
    checkSelfDescribing,
    checkJson,
  ]
  const results = checks.map(check => check({ entries }))
  return results.includes(1) ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks all entry-script contracts from one source inventory',
  help: 'Usage: node .vowen/scripts/check/entry-script-contracts-are-enforced.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
