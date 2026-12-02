import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { runTestLane } from './lane-entrypoint.mts'
import type { RunTestLaneOptions } from './lane-entrypoint.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'run the fast test lane',
  help: 'Usage: pnpm run test:fast',
  json: 'result',
}

export function main(options?: RunTestLaneOptions | undefined): number {
  return runTestLane('fast', options)
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
