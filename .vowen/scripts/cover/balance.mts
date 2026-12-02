import { getScriptArgs } from '../process/script-output.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { parseTestLane } from '../test/lane.mts'
import { runTestProfile } from '../test/profile.mts'
import type { TestProfileReport } from '../test/profile.mts'
import type { TestProfileOptions } from '../test/profile.mts'

export function coverBalanceProfileOptions(lane: TestLane): TestProfileOptions {
  return {
    command: [
      'node',
      '.vowen/scripts/cover/run.mts',
      '--measure',
      '--lane',
      lane,
    ],
    cwd: REPO_ROOT,
    runs: 1,
    timingOnly: false,
    vitestWorkers: true,
  }
}

export function runCoverBalance(lane: TestLane): Promise<TestProfileReport> {
  return runTestProfile(coverBalanceProfileOptions(lane))
}

export async function main(): Promise<number> {
  return (await runCoverBalance(parseTestLane(getScriptArgs()))).exitCode
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'profiles one complete coverage lane with V8 helpers before a timing repair',
  help: `Usage: pnpm run cover:balance <fast|mid|slow>

Profiles one complete coverage lane and its Vitest workers. It records measured hotspots and never writes an allowance.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
