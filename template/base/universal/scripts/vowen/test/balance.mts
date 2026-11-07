import { getScriptArgs } from '../process/script-output.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { parseTestLane } from '../test/lane.mts'
import { runTestProfile } from './profile.mts'
import type { TestProfileReport } from './profile.mts'
import type { TestProfileOptions } from './profile.mts'

export function testBalanceProfileOptions(lane: TestLane): TestProfileOptions {
  return {
    command: ['node', 'scripts/vowen/test.mts', '--lane', lane],
    cwd: REPO_ROOT,
    measure: true,
    runs: 1,
    timingOnly: false,
    vitestWorkers: true,
  }
}

export function runTestBalance(lane: TestLane): Promise<TestProfileReport> {
  return runTestProfile(testBalanceProfileOptions(lane))
}

export async function main(): Promise<number> {
  return (await runTestBalance(parseTestLane(getScriptArgs()))).exitCode
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'profiles one complete test lane with V8 helpers before a timing repair',
  help: `Usage: pnpm run test:balance <fast|mid|slow>

Profiles one complete lane up to the hard cap. It records scheduling and V8 worker evidence. It never writes an allowance.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
