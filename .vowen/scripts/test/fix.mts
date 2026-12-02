import { installChildTeardown } from '../process/lifecycle.mts'
import { runDomainFix } from '../fix/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export function main(): Promise<ScriptResult> {
  return runDomainFix('test', getScriptArgs())
}

const SCRIPT_META: ScriptMeta = {
  describe: 'repairs supported test findings and verifies the selected scope',
  heavyJob: 'test',
  help: 'Usage: pnpm run test:fix [--all | --staged | FILE...] [--dry-run]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
