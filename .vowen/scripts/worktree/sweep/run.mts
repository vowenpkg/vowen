#!/usr/bin/env node
import process from 'node:process'
import { parseArgs } from 'node:util'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { installChildTeardown } from '../../process/lifecycle.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import {
  sweepWorktreesAfterMerge,
  sweepWorktreesOnLifecycle,
} from './lifecycle.mts'
import type { WorktreeSweepLifecycleResult } from './lifecycle.mts'

const logger = getScriptLogger()
export const WORKTREE_SWEEP_WATCHDOG_MS = 60_000
const WORKTREE_SWEEP_TIMEOUT_EXIT_CODE = 124

export interface WorktreeSweepWatchdogOptions {
  exit?: ((code: number) => unknown) | undefined
}

export function startWorktreeSweepWatchdog(
  options?: WorktreeSweepWatchdogOptions | undefined,
): NodeJS.Timeout {
  const resolved = { __proto__: null, ...options }
  const exit = resolved.exit ?? process.exit
  return setTimeout(() => {
    logger.error('Worktree sweep timed out.')
    logger.error(
      `Where: lifecycle worker after ${WORKTREE_SWEEP_WATCHDOG_MS}ms. Saw: incomplete maintenance; wanted bounded completion.`,
    )
    logger.error(
      'Fix: rerun pnpm run sweep:worktrees:visit; preserved worktrees remain untouched.',
    )
    exit(WORKTREE_SWEEP_TIMEOUT_EXIT_CODE)
  }, WORKTREE_SWEEP_WATCHDOG_MS)
}

function lifecycleScriptResult(
  result: WorktreeSweepLifecycleResult | undefined,
): ScriptResult {
  if (!result || result.complete) {
    return { exitCode: 0, data: result }
  }
  const errors = result.errors.length
    ? result.errors
    : ['The maintenance budget ended before the queue completed.']
  return {
    exitCode: 1,
    data: { ...result, errors },
    error:
      `Worktree sweep incomplete.\nWhere: lifecycle worker. Saw: ${errors[0]}; wanted a complete maintenance pass.\n` +
      'Fix: rerun pnpm run sweep:worktrees:visit; preserved worktrees remain untouched.',
  }
}

export async function main(): Promise<ScriptResult> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      candidate: { type: 'string' },
      reason: { type: 'string', default: 'visit' },
      repo: { type: 'string', default: REPO_ROOT },
      target: { type: 'string' },
    },
    strict: true,
  })
  if (values.reason !== 'land' && values.reason !== 'visit') {
    throw new Error(
      'Invalid worktree sweep reason. Expected land or visit. Supply --reason land or --reason visit.',
    )
  }
  installChildTeardown()
  const timer = startWorktreeSweepWatchdog()
  try {
    if (values.reason === 'land' && !values.target) {
      return lifecycleScriptResult(await sweepWorktreesAfterMerge(values.repo))
    } else {
      return lifecycleScriptResult(
        await sweepWorktreesOnLifecycle({
          candidatePath: values.candidate,
          reason: values.reason,
          repoRoot: values.repo,
          targetRef: values.target,
        }),
      )
    }
  } finally {
    clearTimeout(timer)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'run bounded worktree maintenance with shared locking and visit cadence',
  help: 'Usage: pnpm run sweep:worktrees:visit [--repo path] [--reason visit|land] [--target local-branch] [--candidate path]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
