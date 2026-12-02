#!/usr/bin/env node
// Claude Code PreToolUse hook — no-premature-commit-kill-guard.
//
// Three Bash anti-patterns, one theme — a git/test op hung or torn down in a
// context that can't finish it. A `git commit` (and rebase/merge/cherry-pick,
// which also fire the pre-commit chain) runs the staged tests, BOUNDED to ~60s
// on BOTH paths: the non-blocking reminder (STAGED_TEST_TIMEOUT_MS in
// _shared/util.mts) and the blocking pre-commit step (STAGED_TEST_BUDGET_S
// in .git-hooks/vowen/pre-commit, which kills the whole process group — the sfw
// wrapper + vitest workers — and fails open at the ceiling). Both still take
// real time. A commit that is "still running" before ~60s elapses is NOT a
// hang, and the bound means an sfw-proxy deadlock self-clears — so do not kill
// it; let the budget do it.
//
//   1. Backgrounding it (`run_in_background: true`) hides the bounded run's
//      completion, so the operator checks too early, sees it "still going",
//      and concludes it hung.
//   2. Then `pkill`/`kill` of the git op, or the vitest it spawned, tears down
//      a mid-hook run — which corrupts the index (a half-written
//      `.git/index.lock`) and leaks vitest worker processes. A `git push` has
//      the same shape, its pre-push gate is also bounded, and a BROAD kill
//      pattern (bare `git push` / `pre-push`) matches the same op in every
//      sibling checkout — so it can reap a PARALLEL session's git op in
//      another repo.
//   3. `local-ci run … --pause-on-failure` (the `ci:local` shape) holds the run
//      at the first failing step for an interactive keypress. A non-interactive
//      agent can never answer it, so the run parks forever AND pins the
//      worktree's `.git/index.lock`, wedging every concurrent `git commit` in
//      that checkout. Independent of run_in_background (the harness may
//      auto-background a slow foreground commit), so matched on command shape.
//
// Both are blocked here so the loop can't start: run git ops in the FOREGROUND
// and WAIT for the bounded hook; never kill one mid-flight. When a kill is
// genuinely needed, scope it to a repo path + verify the PID's cwd.
//
// Detection (AST-parsed via _shared/shell-command.mts, never raw regex on the
// line — args are inspected only after parseCommands extracts them):
//   - run_in_background === true AND the command invokes
//     `git <commit|rebase|merge|cherry-pick>`.
//   - a `pkill`/`kill`/`killall` whose args reference `git commit`/`git push`,
//     a `pre-commit`/`pre-push` hook process, or a bare `vitest` run. The
//     worker-scoped reap `vitest/dist/workers` is EXEMPT — it is the
//     documented orphan-recovery, not a teardown of a live run.
//
// Bypass: `Allow background-git bypass` typed verbatim in a recent user turn
// (e.g. a genuinely long migration commit you'll babysit out-of-band, or
// reaping a confirmed-dead leaked vitest).
//
// Fails open on parse / payload errors.

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor, findInvocation } from '../_shared/shell/command.mts'

// Dispatcher pre-flight: the guard can only ever block when the command
// contains one of these substrings, so the dispatcher skips importing it
// otherwise. Complete because every block path requires one verbatim:
//   - `git` — the bg-git path matches `git <commit|rebase|merge|cherry-pick>`.
//   - `pause-on-failure` — the pausing-CI path always requires the literal
//     `--pause-on-failure` flag in the command.
//   - `kill` — the teardown path runs `pkill`/`killall`/`kill`, all of which
//     contain `kill` as a substring (and `commandsFor` requires the binary
//     name verbatim before any block).
export const triggers: readonly string[] = ['git', 'kill', 'pause-on-failure']

const GIT_PRE_COMMIT_SUBCOMMANDS = ['commit', 'rebase', 'merge', 'cherry-pick']

// True when the command invokes a git subcommand that triggers the pre-commit
// chain, and thus the bounded staged-test reminder.
export function invokesPreCommitGit(command: string): string | undefined {
  for (let i = 0, { length } = GIT_PRE_COMMIT_SUBCOMMANDS; i < length; i += 1) {
    const sub = GIT_PRE_COMMIT_SUBCOMMANDS[i]!
    if (findInvocation(command, { binary: 'git', subcommand: sub })) {
      return `git ${sub}`
    }
  }
  return undefined
}

// True when the command runs local-ci with `--pause-on-failure` (the canonical
// `ci:local` shape, directly or via the `ci/local/run.mts run` wrapper).
// That flag holds the container at the first failing step waiting for an
// interactive keypress. The agent is non-interactive — it can never answer the
// pause — so the run parks indefinitely, and because local-ci stages into the
// worktree it pins the worktree's `.git/index.lock`, wedging every concurrent
// `git commit` in that checkout (observed: a backgrounded relock commit parked
// ~5h behind a paused `ci:local`). `ci:local` is for a human at a terminal; an
// agent must run the non-pausing CI path instead.
export function invokesPausingCi(command: string): string | undefined {
  // local-ci can be invoked directly (`local-ci run …`) or through the
  // vowen wrapper (`node .vowen/scripts/ci/local/run.mts run …`).
  const hit =
    findInvocation(command, { binary: 'local-ci', subcommand: 'run' }) ||
    commandsFor(command, 'node').some(c =>
      c.args.some(a => a.includes('ci/local/run.mts')),
    )
  if (!hit) {
    return undefined
  }
  // Only the pausing form is the trap — a plain `local-ci run` (CI / --quiet)
  // exits on failure and is fine. Inspect the already-extracted command text.
  return command.includes('--pause-on-failure')
    ? 'local-ci run --pause-on-failure'
    : undefined
}

// True when the command is a process-kill (`pkill`/`kill`/`killall`) whose
// args target an in-flight git op or its test run — the premature-teardown
// shape. Matches `vitest`, `git commit`/`git push`, and the hook process
// names `pre-commit`/`pre-push`; a bare `kill <pid>` with no git/test token
// is NOT matched.
//
// Exempt: `vitest/dist/workers` is the blessed orphan-reap (the
// stale-process-sweeper's own target, per CLAUDE.md) — a kill pattern scoped
// to that worker path reaps a CONFIRMED-dead worker, not a live run.
//
// Bare/unscoped patterns (`pkill -f "git push"`, `pkill -f pre-push`) are
// still caught: they match the SAME op in every sibling checkout, so an
// unqualified kill reaps a parallel/Codex session's in-flight op in another
// repo. Point the operator at a repo-path-qualified, cwd-verified kill
// instead.
const BLESSED_REAP = 'vitest/dist/workers'
export function killsGitOpOrTestRun(command: string): string | undefined {
  for (const bin of ['pkill', 'killall', 'kill']) {
    const cmds = commandsFor(command, bin)
    for (let i = 0, { length } = cmds; i < length; i += 1) {
      // The kill TARGET is the `-f`/`-9` pattern string the user passes to
      // pkill — a literal search pattern, not a parseable command. Plain
      // substring tests are the right tool (and stay clear of the
      // command-regex-in-hooks reminder); commandsFor already AST-extracted
      // the kill invocation, this only inspects its argument text.
      const joined = cmds[i]!.args.join(' ')
      if (joined.includes(BLESSED_REAP)) {
        continue
      }
      if (joined.includes('vitest')) {
        return `${bin} … vitest`
      }
      if (joined.includes('git push')) {
        return `${bin} … git push`
      }
      if (joined.includes('git commit')) {
        return `${bin} … git commit`
      }
      if (joined.includes('pre-push')) {
        return `${bin} … pre-push`
      }
      if (joined.includes('pre-commit')) {
        return `${bin} … pre-commit`
      }
    }
  }
  return undefined
}

export function backgroundBlockMessage(label: string): string {
  return [
    `no-premature-commit-kill-guard: \`${label}\` was backgrounded - its pre-commit chain is bounded to ~60s but still takes real time.`,
    'fix: run it in the foreground and wait; a still-running commit is not a hang, and backgrounding invites a premature kill that corrupts the index.',
  ].join('\n')
}

export function killBlockMessage(label: string): string {
  return [
    `no-premature-commit-kill-guard: \`${label}\` would tear down an in-flight git/test op - that corrupts the index and leaks vitest workers.`,
    'fix: wait, the ~60s bound self-clears; if genuinely dead, scope the kill to a full repo path and verify the PID cwd first, or reap only `pkill -f "vitest/dist/workers"`.',
  ].join('\n')
}

export function pausingCiBlockMessage(label: string): string {
  return [
    `no-premature-commit-kill-guard: \`${label}\` pauses at the first failing step for a keypress - a non-interactive session can never answer it, and it pins .git/index.lock.`,
    'fix: drop `--pause-on-failure` (`local-ci run --all --quiet` exits on failure), or run the `/vowen:fix` skill instead.',
  ].join('\n')
}

export const check = bashGuard((command, payload) => {
  const backgrounded = payload.tool_input?.run_in_background === true
  const bgGit = backgrounded ? invokesPreCommitGit(command) : undefined
  const killTarget = killsGitOpOrTestRun(command)
  // The pausing-CI trap is independent of run_in_background: the harness may
  // auto-background a slow foreground command, so the field can't be relied on.
  // Match the command shape directly.
  const pausingCi = invokesPausingCi(command)

  if (!bgGit && !killTarget && !pausingCi) {
    return undefined
  }

  if (bgGit) {
    return block(backgroundBlockMessage(bgGit))
  }
  if (killTarget) {
    return block(killBlockMessage(killTarget))
  }
  return block(pausingCiBlockMessage(pausingCi!))
})

export const hook = defineHook({
  bypass: ['background-git'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
