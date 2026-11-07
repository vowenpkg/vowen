#!/usr/bin/env node
// Claude Code PreToolUse hook — rebase-during-merge-guard.
//
// Blocks a FRESH `git rebase <base>` start while a peer's merge or rebase is
// already open in the same shared checkout. Observed live: an agent ran rebase
// operations against a rebase another actor had started; the two contended on
// the index and the working tree was destroyed.
//
// A rebase CONTINUATION, ABORT, SKIP, or edit-todo is never blocked — those are
// the recovery path out of an existing sequencer, and corrupt-rebase-guard
// already gates a `--continue` that would record a wipe. The hole this closes
// is a NEW rebase started on top of a peer's open sequencer, which neither the
// deletion gates nor corrupt-rebase-guard watch.
//
// The judgment lives in `rebase-start-shape.mts` (pure, unit-tested). This file
// only gathers two facts: whether the command starts a fresh rebase, and
// whether the checkout already holds an open merge or rebase.

import { existsSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  isFreshRebaseStart,
  rebaseDuringSequencerReason,
} from './rebase-start-shape.mts'

/**
 * Budget for the one git read below. Resolving the git dir is local plumbing,
 * so a slow answer means something is wrong rather than something is big; the
 * guard fails open instead of hanging the tool call.
 */
const GIT_READ_TIMEOUT_MS = 5000

/**
 * The absolute `.git` directory, or undefined when the read fails. Resolved
 * rather than assumed, so a worktree whose git dir lives elsewhere is read
 * correctly instead of probing a `.git` file that is really a pointer.
 */
export function resolveGitDir(): string | undefined {
  try {
    const result = spawnSync('git', ['rev-parse', '--absolute-git-dir'], {
      stdio: 'pipe',
      stdioString: true,
      timeout: spawnTimeoutMs(GIT_READ_TIMEOUT_MS),
    })
    if (result.status !== 0 || typeof result.stdout !== 'string') {
      return undefined
    }
    const dir = result.stdout.trim()
    return dir === '' ? undefined : dir
  } catch {
    return undefined
  }
}

/**
 * Whether a merge is paused in `gitDir`. `MERGE_HEAD` exists only while a merge
 * is unresolved, so its presence both detects the merge and says it is open.
 */
export function mergeIsInProgress(gitDir: string): boolean {
  return existsSync(path.join(gitDir, 'MERGE_HEAD'))
}

/**
 * Whether a rebase is paused in `gitDir`. Both layouts are covered:
 * `rebase-merge` for an interactive or merge-based rebase, `rebase-apply` for
 * an am-based one.
 */
export function rebaseIsInProgress(gitDir: string): boolean {
  return (
    existsSync(path.join(gitDir, 'rebase-merge')) ||
    existsSync(path.join(gitDir, 'rebase-apply'))
  )
}

export const check = bashGuard((command, payload) => {
  if (!isFreshRebaseStart(command)) {
    return undefined
  }
  const gitDir = resolveGitDir()
  if (gitDir === undefined) {
    return undefined
  }
  const reason = rebaseDuringSequencerReason({
    freshRebaseStart: true,
    mergeInProgress: mergeIsInProgress(gitDir),
    rebaseInProgress: rebaseIsInProgress(gitDir),
  })
  if (!reason) {
    return undefined
  }

  void payload

  return block(
    verdictLine(
      'block',
      'rebase-during-merge-guard',
      `starting a rebase now collides with a peer — ${reason}. Wait for the open sequencer to finish, or resolve it with \`git status\` first; a second sequencer on one index is what wipes a shared checkout\n`,
    ),
  )
})

export const hook = defineHook({
  bypass: ['rebase-during-merge'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
