#!/usr/bin/env node
// Claude Code Stop hook — no-orphaned-staging.
//
// Fires at turn-end. Checks `git diff --cached --name-only` in
// $CLAUDE_PROJECT_DIR. If anything is staged but uncommitted, emits
// a stderr warning listing the orphaned paths.
//
// The vowen rule (CLAUDE.md "Don't leave the worktree dirty"):
//
//   Stage only when you're about to commit. `git add` and `git
//   commit` belong on the same line (chained with `&&`) OR in the
//   same Bash call. Don't stage as a side-effect of "preparing"
//   — staging is a commit-time action.
//
// A turn that ends with staged-but-uncommitted hunks tends to be
// either:
//   (a) the agent forgot the commit half of `git add && git commit`,
//   (b) a failed pre-commit hook unstuck the index, or
//   (c) the agent staged "for later" — exactly what this rule
//       forbids.
//
// All three are the same failure mode: the next session sees an
// already-staged index and has to figure out the intent. The
// reminder makes the dangling state visible at the very turn that
// created it.
//
// Verdict: notify, never blocks. Stop hooks fire AFTER the turn
// ended; there's no tool call to refuse. The signal goes to stderr so
// the next message includes the warning. The agent can then either
// commit or explicitly explain why the staged state is intentional.

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { listStagedFiles } from '../_shared/staged-index.mts'

export const check = (): GuardResult => {
  // The harness-supplied project dir, which stays correct when a tool has
  // chdir'd; it falls back to cwd rather than answering empty.
  const repoDir = resolveProjectPath()

  const staged = listStagedFiles(repoDir)
  if (staged.length === 0) {
    return undefined
  }

  let message =
    '[no-orphaned-staging] Turn ended with staged-but-uncommitted files:\n'
  const fs = staged.slice(0, 10)
  for (let i = 0, { length } = fs; i < length; i += 1) {
    const f = fs[i]!
    message += `  - ${f}\n`
  }
  if (staged.length > 10) {
    message += `  ... and ${staged.length - 10} more\n`
  }
  message +=
    '\nVowen rule: stage only when about to commit. Either:\n' +
    '  • Run `git commit` to finish the work, OR\n' +
    '  • Run `git reset` to unstage (keep changes in working tree).\n' +
    '\nCLAUDE.md → "Don\'t leave the worktree dirty" → "Stage only when ' +
    'you\'re about to commit".\n'

  return notify(message)
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
