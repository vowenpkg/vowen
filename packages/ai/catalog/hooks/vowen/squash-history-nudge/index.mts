#!/usr/bin/env node
// Admin-only cadence reminder; policy selects private squash or public consolidation.
import process from 'node:process'
import { resolveGitCheckoutFs } from '../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { readRepositoryHistoryPolicy } from '../../../../../../.vowen/scripts/git/history/context.mts'

import {
  currentBranch,
  gitOut,
  resolveDefaultBranch,
} from '../shared/git/branch.mts'
import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import type { ToolCallPayload } from '../shared/payload.mts'
import {
  isOptedIn,
  readRoster,
  resolveRepoName,
} from '../shared/vowen/roster.mts'
import { resolveProjectPath } from '../shared/paths.mts'
import { verdictLine } from '../shared/verdict.mts'

const DEFAULT_HISTORY_COMMIT_THRESHOLD = Number.parseInt(
  process.env['VOWEN_SQUASH_HISTORY_COMMIT_THRESHOLD'] ?? '50',
  10,
)

export interface SquashHistoryCheckOptions {
  readonly commitThreshold?: number | undefined
}

export { isOptedIn, readRoster, resolveRepoName }

function commitCount(cwd: string, ref: string): number {
  const out = gitOut(cwd, ['rev-list', '--count', ref])
  /* c8 ignore start - defensive: git rev-list --count fails only on repo corruption, unreachable in tests */
  if (out === undefined) {
    return 0
  }
  /* c8 ignore stop */
  const n = Number.parseInt(out, 10)
  /* c8 ignore next - defensive: git rev-list --count always returns a decimal integer */
  return Number.isFinite(n) ? n : 0
}

function historyCommitCount(config: {
  repoRoot: string
  branch: string
  publicHistory: boolean
}): number {
  const { repoRoot, branch, publicHistory } = config
  if (publicHistory) {
    return Number(
      gitOut(repoRoot, ['rev-list', '--count', branch, '--not', '--tags']) ??
        '0',
    )
  }
  return commitCount(repoRoot, branch)
}

export const check = (
  payload: ToolCallPayload,
  options: SquashHistoryCheckOptions = {},
): GuardResult => {
  const opts = { __proto__: null, ...options } as SquashHistoryCheckOptions
  const cwd = resolveProjectPath(payload?.cwd)
  const commitThreshold =
    opts.commitThreshold ?? DEFAULT_HISTORY_COMMIT_THRESHOLD

  const repoRoot = resolveGitCheckoutFs(cwd)?.root ?? cwd
  const context = readRepositoryHistoryPolicy(repoRoot)
  if (
    context.policy.mode === 'none' ||
    !context.access ||
    !context.repository
  ) {
    return undefined
  }
  const repoName = context.repository.name

  const branch = currentBranch(repoRoot)
  const base = resolveDefaultBranch(repoRoot)
  if (branch !== base) {
    return undefined
  }

  const publicHistory = context.policy.mode === 'consolidate'
  if (publicHistory && !gitOut(repoRoot, ['tag', '--merged', branch])) {
    return undefined
  }
  const count = historyCommitCount({ repoRoot, branch, publicHistory })
  if (count <= commitThreshold) {
    return undefined
  }

  return notify(
    verdictLine(
      'hint',
      publicHistory ? 'consolidate-history-nudge' : 'squash-history-nudge',
      `${repoName}/${branch}: ${count} ${publicHistory ? 'unreleased' : 'total'} commits. Run pnpm run git:history --dry-run.`,
    ),
  )
}

export const hook = defineHook({
  bypass: ['squash-history-nudge'],
  bypassOptional: true,
  check,
  event: 'Stop',
  mode: 'vowen',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
