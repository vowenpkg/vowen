import { getScriptArgs } from '../process/script-output.mts'
import './scratch-isolation.mts'

import process from 'node:process'
import path from 'node:path'

import {
  aggregateCoverageShards,
  parseCoverageAggregateArgs,
} from './shard/gate.mts'
import { collectCoverageShard } from './shard/run.mts'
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

export async function main(): Promise<void> {
  const args = getScriptArgs()
  const collect = args.length === 1 && args[0]?.startsWith('--collect=')
  const count = parseCoverageAggregateArgs(
    collect ? [`--shards=${args[0]!.slice('--collect='.length)}`] : args,
  )
  if (collect) {
    for (let index = 1; index <= count; index += 1) {
      await collectCoverageShard({ index, count })
    }
  }
  process.exitCode = await aggregateCoverageShards(count)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates all coverage shard evidence and applies coverage, type and native gates',
  heavyJob: 'coverage',
  help: 'Usage: pnpm run cover:aggregate (--shards=count | --collect=count)',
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
