#!/usr/bin/env node

// prefer-async-spawn: sync-required -- setup applies these Git settings inline
import { spawnSync } from 'node:child_process'
import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export const GIT_PERFORMANCE_SETTINGS = [
  ['core.untrackedCache', 'true'],
  ['core.preloadIndex', 'true'],
] as const

export function applyGitPerformanceSettings(): boolean {
  for (const [key, value] of GIT_PERFORMANCE_SETTINGS) {
    const result = spawnSync('git', ['config', '--local', key, value], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: 'pipe',
    })
    if (result.status !== 0) {
      return false
    }
  }
  const unset = spawnSync(
    'git',
    ['config', '--local', '--unset', 'core.fsmonitor'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  )
  return unset.status === 0 || unset.status === 5
}

const SCRIPT_META: ScriptMeta = {
  describe: 'enable measured Git index performance settings',
  help: 'Usage: pnpm run setup:git',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => {
    if (getScriptArgs().length > 0) {
      throw new Error('setup:git takes no arguments')
    }
    return { __proto__: null, ok: applyGitPerformanceSettings() }
  }, SCRIPT_META)
}
