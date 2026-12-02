import { installChildTeardown } from '../process/lifecycle.mts'
import { runDomainFix } from '../fix/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export function main(): Promise<ScriptResult> {
  return runDomainFix('lint', getScriptArgs())
}

const SCRIPT_META: ScriptMeta = {
  describe: 'repairs supported lint findings and verifies the selected scope',
  heavyJob: 'build',
  help: 'Usage: pnpm run lint:fix [--all | --staged | FILE...]',
  json: 'result',
  replaces: ['oxlint --fix', 'eslint --fix'],
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
