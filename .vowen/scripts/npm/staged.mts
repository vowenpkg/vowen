import { isMainModule } from '../process/is-main-module.mts'
import { runNpmStaged } from './util.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe: "lists this repository's unpublished staged npm packages",
  help: 'Usage: pnpm run npm:staged [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(runNpmStaged, SCRIPT_META)
}
