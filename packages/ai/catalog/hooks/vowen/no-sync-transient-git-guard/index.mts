#!/usr/bin/env node
// Claude Code PreToolUse hook — no-sync-transient-git-guard.
//
// Blocks a sync-shaped `git commit` when the target repo is in a
// transient git state — detached HEAD or in-progress rebase / merge /
// cherry-pick. Committing in that state lands the sync on a stale or
// throwaway ref instead of the branch tip, stranding the commit and
// corrupting another session's in-flight operation.
//
// Why this exists: 2026-06-02 a vowen sync's manual commit loop ran
// `git commit -m "chore(vowen): sync template@<sha>"` across
// every vowen repo. vowen-lib was mid-`git cherry-pick` on a detached
// HEAD, another session's work; the loop ignored that and committed the
// sync onto the detached HEAD, breaking the cherry-pick sequencer.
// sync-scaffolding's own auto-commit already skips this state — but a
// hand-typed loop bypassed that check. This hook enforces it at the Bash
// layer so NO commit path, script, loop, or manual, can land a sync on
// a transient ref.
//
// Skipped silently:
//   - tool_name !== 'Bash'.
//   - Command isn't a sync-prefixed `git commit`.
//   - Target repo is on a normal branch tip, the common case.
//
// No bypass: there is never a legitimate reason to land a sync commit
// on a transient ref. Finish, or abort, the in-progress operation first.
//
// Exit codes:
//   0  — allow.
//   2  — block. Stderr carries the operator-facing message.
//
// Fails open on any internal error (exit 0 + stderr log).

import { extractGitCwd } from '../_shared/git/cwd.mts'
import { isInTransientGitState } from '../_shared/git/state.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'

const SYNC_PREFIX = 'chore(vowen): sync template@'

/**
 * Extract the `-m` / `--message` value from a `git commit` invocation, if any.
 * Returns the first message argument or undefined.
 */
export function commitMessage(command: string): string | undefined {
  for (const c of commandsFor(command, 'git')) {
    if (!c.args.includes('commit')) {
      continue
    }
    for (let i = 0, { length } = c.args; i < length; i += 1) {
      const a = c.args[i]
      if ((a === '--message' || a === '-m') && c.args[i + 1] !== undefined) {
        return c.args[i + 1]
      }
      if (a?.startsWith('--message=')) {
        return a.slice('--message='.length)
      }
    }
  }
  return undefined
}

export const check = bashGuard(command => {
  const message = commitMessage(command)
  if (message === undefined || !message.startsWith(SYNC_PREFIX)) {
    return undefined
  }
  // Scope the cwd lookup to the `git commit` invocation itself — a `-C` on
  // an unrelated invocation (e.g. a `rev-parse` inside a `$(…)` substitution)
  // must not redirect the transient-state probe to a different repo.
  const repoDir = extractGitCwd(command, { subcommand: 'commit' })
  if (!isInTransientGitState(repoDir)) {
    return undefined
  }
  return block(
    [
      'no-sync-transient-git-guard: sync commit blocked on a transient git ref - detached HEAD or an in-progress rebase/merge/cherry-pick.',
      `where: ${repoDir}`,
      'fix: finish or abort the in-progress operation, return to the branch tip, then re-run the sync. No bypass.',
    ].join('\n'),
  )
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
