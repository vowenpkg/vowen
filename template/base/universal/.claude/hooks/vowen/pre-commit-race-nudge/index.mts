#!/usr/bin/env node
// Claude Code PreToolUse hook — pre-commit-race-nudge.
//
// Nudges away from reflexively reaching for `git commit --no-verify` when the
// real failure is a parallel session racing the shared `.git/` index, not a
// genuine pre-commit failure on your own change.
//
// Incident (2026-06-04): two commits used --no-verify because a sibling
// worktree session's pre-commit kept racing the shared `.git/` index on a
// dangling `_local-not-for-reuse-ci.yml` object — reproducible, not the agent's
// change. The agent verified each tree green independently before bypassing, but
// --no-verify is a blunt instrument: it skips ALL validation, so a real failure
// in your own change would slip through too. The right move for an index race is
// to RETRY, the lock clears when the other session's git op finishes, or commit
// from an isolated index — not to disable the gate.
//
// This is a REMINDER (exit 0 + stderr), not a block — `--no-verify` is already
// gated behind no-revert-guard, which declares and prints its own phrase. This
// hook only fires when that bypass is in play, to steer the recovery.
//
// Fires on Bash `git commit ... --no-verify` (or `-n`). Stays silent for
// KEEL_SYNC=1 cascade commits (the documented --no-verify exception).

import { isGitCommit } from '../_shared/commit-command.mts'
import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import {
  invocationHasFlag,
  isKeelSyncCommand,
} from '../_shared/shell-command.mts'

const NO_VERIFY_FLAGS = ['--no-verify', '-n']

export const hook = defineHook({
  check: bashGuard((command, payload) => {
    // Cascade commits legitimately use --no-verify (KEEL_SYNC=1 exception).
    if (isKeelSyncCommand(command)) {
      return undefined
    }
    if (!isGitCommit(command)) {
      return undefined
    }
    if (!invocationHasFlag(command, 'git', NO_VERIFY_FLAGS)) {
      return undefined
    }
    void payload
    // States the recovery WITHOUT spelling no-revert-guard's phrase. That
    // phrase belongs to that guard, which declares it and prints its own
    // footer; repeating it here made this nudge advertise a bypass it does not
    // own, which bypass-phrases-are-metadata reads as an undeclared phrase.
    return notify(
      'pre-commit-race-nudge: --no-verify skips ALL validation, not just the ' +
        'failing check.\n' +
        'where: an `index.lock`/`bad object` failure usually means a ' +
        'parallel session is racing the shared `.git/`.\n' +
        'fix: retry the commit once the lock clears; let no-revert-guard ' +
        'offer its own bypass only as a last resort.',
    )
  }),
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})
void runHook(hook, import.meta.url)
