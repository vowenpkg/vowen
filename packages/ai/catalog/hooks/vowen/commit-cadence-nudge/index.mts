#!/usr/bin/env node
// Claude Code Stop hook: commit-cadence-nudge.
//
// Fires at turn-end. Reinforces prompt local landing in the worktree workflow:
//
//   1. Commit each logical step as it lands. At turn-end, remind the agent to
//      commit or preserve any remaining worktree edits.
//   2. Land signed commits promptly. Run operation-required checks and track
//      style, coverage, and broad audits as follow-ups.
//
// Reminder, not a block: a Stop hook fires AFTER the turn; there's no tool call
// to refuse. The reminder keeps the local landing loop short.
//
// Scope: only nudges inside a worktree, the workflow this rule targets. In the
// primary checkout, dirty-worktree-stop-guard + commit-pr-nudge cover
// the dirty/landing cases; this hook stays quiet there to avoid double-nagging.

import { resolveGitCheckoutFs } from '../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { gitPorcelain } from '../../../../../../.vowen/scripts/git/porcelain.mts'
import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import { gitOut, resolveDefaultBranch } from '../shared/git/branch.mts'
import { verdictLine } from '../shared/verdict.mts'
import { resolveProjectPath } from '../shared/paths.mts'

// A linked worktree has a distinct working-tree git dir from the common dir;
// the primary checkout has them equal. Returns true only for linked worktrees.
function isLinkedWorktree(repoDir: string): boolean {
  const checkout = resolveGitCheckoutFs(repoDir)
  return Boolean(checkout && checkout.gitDirectory !== checkout.commonDirectory)
}

// Count of tracked/untracked changes, porcelain lines. Vendored / untracked-
// by-default trees aren't the cadence target, but a coarse count is enough for
// a reminder — the dirty-worktree hook handles the precise path listing.
function uncommittedCount(repoDir: string): number {
  const status = gitPorcelain(repoDir)
  return status.ok ? status.entries.length : 0
}

// Commits on HEAD not yet on the merge base with the default branch — i.e. work
// staged to land. Resolves the base via origin/HEAD, falling back main → master
// per the vowen default-branch rule.
function commitsAheadOfBase(repoDir: string): number {
  const base = resolveDefaultBranch(repoDir)
  const count = gitOut(repoDir, ['rev-list', '--count', `origin/${base}..HEAD`])
  const n = Number(count)
  return Number.isFinite(n) ? n : 0
}

export const check = (): GuardResult => {
  const repoDir = resolveProjectPath()

  // Only nudge in a linked worktree — the workflow this rule targets.
  if (!isLinkedWorktree(repoDir)) {
    return undefined
  }

  const dirty = uncommittedCount(repoDir)
  const ahead = commitsAheadOfBase(repoDir)
  if (dirty === 0 && ahead === 0) {
    return undefined
  }

  const parts: string[] = []
  if (dirty > 0) {
    parts.push(
      `${dirty} uncommitted change(s); commit or preserve this logical step now`,
    )
  }
  if (ahead > 0) {
    parts.push(
      `${ahead} signed commit(s) ahead of the target branch; land reviewed commits, then run required verification and track quality findings as follow-ups`,
    )
  }
  return notify(verdictLine('hint', 'commit-cadence-nudge', parts.join('; ')))
}

export const hook = defineHook({
  check,
  event: 'Stop',
  scope: 'convention',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
