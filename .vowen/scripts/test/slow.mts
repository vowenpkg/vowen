import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { runTestLane } from './lane-entrypoint.mts'
import type { RunTestLaneOptions } from './lane-entrypoint.mts'

const SCRIPT_META: ScriptMeta = {
  describe: 'run the slow test lane',
  help: 'Usage: pnpm run test:slow',
  json: 'result',
}

export function main(options?: RunTestLaneOptions | undefined): number {
  return runTestLane('slow', options)
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
