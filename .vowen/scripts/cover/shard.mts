import { getScriptArgs } from '../process/script-output.mts'
import './scratch-isolation.mts'

import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { collectCoverageShard, parseCoverageShardArgs } from './shard/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  registerActiveRun,
  unregisterActiveRun,
} from '../process/active-run-marker.mts'
import { COVERAGE_SCRATCH_DIR, REPO_ROOT } from '../paths.mts'
import { strictDeleteSync } from '../fs/strict.mts'
import { assertWorkspaceDependenciesInstalled } from '../lib/workspace-installation.mts'

const logger = getScriptLogger()

export async function main(): Promise<void> {
  const receipt = await collectCoverageShard(
    parseCoverageShardArgs(getScriptArgs()),
  )
  logger.log(
    `Coverage shard evidence saved: ${receipt}. Global coverage requires cover:aggregate.`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'collects one coverage shard as partial evidence for the aggregate gate',
  heavyJob: 'coverage',
  help: 'Usage: pnpm run cover:shard --shard=index/count [--force-fresh]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  void runMain(async () => {
    assertWorkspaceDependenciesInstalled(REPO_ROOT)
    registerActiveRun()
    let completed = false
    try {
      await main()
      completed = true
    } finally {
      unregisterActiveRun()
      if (completed && (process.exitCode ?? 0) === 0) {
        strictDeleteSync(COVERAGE_SCRATCH_DIR, {
          base: path.dirname(COVERAGE_SCRATCH_DIR),
        })
      }
    }
  }, SCRIPT_META)
}
