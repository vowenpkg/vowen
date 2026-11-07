#!/usr/bin/env node
// Claude Code PreToolUse hook — detached-head-write-guard.
//
// Blocks a history-writing git command when the checkout it would run in has a
// DETACHED HEAD.
//
// THE HAZARD, OBSERVED. An agent session's working directory is not stable. In
// one session the harness relocated cwd across registered worktrees mid-run —
// `odai` -> `odai-wt-2b` -> `odai` — with no command asking it to. The primary
// checkout was on `main`; the worktree sat at a detached HEAD from two weeks
// earlier. Nothing was damaged only because every command happened to carry an
// explicit `cd <repo>;` prefix, which is a habit, not a guarantee.
//
// A commit made on a detached HEAD belongs to no branch. It is not on `main`,
// no push will carry it, and `git log main` will not show it. The work looks
// landed to the session that made it and is invisible to everyone else — the
// same silent-absence shape as a guard that never loads. It is recoverable
// only by someone who thinks to look for a dangling commit.
//
// So this guard does not try to police cwd, which is the harness's to move. It
// checks the ONE property that makes a relocation dangerous: writing history
// where there is no branch to write it to.
//
// Read-only git (status/log/diff/show) is untouched — inspecting a detached
// worktree is exactly how you find out where you are.
//
// Bypass: `Allow detached-head-write bypass` typed verbatim in a recent user
// turn. Legitimate detached work exists (bisect, a deliberate spike); it just
// has to be said out loud.

import { existsSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor, gitSubcommand } from '../_shared/shell-command.mts'

/**
 * Git subcommands that write history or refs. A detached HEAD makes each one
 * either unreachable (`commit`) or destructive in a place nobody is looking.
 */
export const HISTORY_WRITING_SUBCOMMANDS: readonly string[] = [
  'am',
  'cherry-pick',
  'commit',
  'merge',
  'rebase',
  'revert',
]

/**
 * Whether a parsed git argv writes history.
 *
 * Subcommand extraction lives in {@link gitSubcommand}: the global-flag arity
 * that makes `git -C <path> commit` parse correctly is git knowledge shared by
 * every git guard, and a second copy would drift.
 *
 * Deliberately narrow: `status`, `log`, `diff`, `show` and `worktree list` are
 * how an operator DISCOVERS a detached HEAD, so blocking them would hide the
 * state this guard exists to surface.
 */
export function writesHistory(args: readonly string[]): boolean {
  const subcommand = gitSubcommand(args)
  return (
    subcommand !== undefined && HISTORY_WRITING_SUBCOMMANDS.includes(subcommand)
  )
}

/**
 * Whether `cwd` is a git checkout whose HEAD is detached.
 *
 * `git symbolic-ref -q HEAD` exits non-zero exactly when HEAD points at a
 * commit rather than a branch — the same probe the keel uses to resolve a
 * default branch, so the two never disagree. A non-repo or an unreadable
 * checkout reports `false`: a guard that cannot measure must not block.
 */
/**
 * Whether git is mid-sequencer: a rebase, an `am`, a cherry-pick/revert run, or
 * a bisect.
 *
 * Each of those detaches HEAD by design and owns its own way out, so the
 * detached state is a STEP rather than the hazard this guard is about. Probed
 * through `git rev-parse --git-path`, so it resolves correctly in a linked
 * worktree, where the sequencer state lives under that worktree's own dir.
 */
export function sequencerInProgress(cwd: string): boolean {
  const markers = [
    'rebase-merge',
    'rebase-apply',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_LOG',
  ]
  for (let i = 0, { length } = markers; i < length; i += 1) {
    const probe = spawnSync('git', ['rev-parse', '--git-path', markers[i]!], {
      cwd,
      encoding: 'utf8',
    })
    // `--git-path` answers RELATIVE to the repo, so it must be resolved
    // against `cwd` rather than the hook process's own directory - which is
    // never the checkout being judged.
    if (probe.status === 0 && typeof probe.stdout === 'string') {
      const marker = probe.stdout.trim()
      if (marker && existsSync(path.resolve(cwd, marker))) {
        return true
      }
    }
  }
  return false
}

export function headIsDetached(cwd: string): boolean {
  const inRepo = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd,
    encoding: 'utf8',
  })
  if (inRepo.status !== 0) {
    return false
  }
  // A rebase, an `am`, a cherry-pick/revert run, or a bisect DETACHES HEAD as
  // part of how it works, and its own continue/abort/skip is the only way back
  // onto a branch. Blocking those strands the operator: this guard's fix line
  // asks for a `cd` prefix that its sibling `avoid-cd-nudge` refuses, so every
  // spelling of `git rebase --continue` was rejected and a half-applied rebase
  // could be neither finished nor abandoned. Measured live, with an autostash
  // holding a peer session's only copy of its work.
  if (sequencerInProgress(cwd)) {
    return false
  }
  const head = spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], {
    cwd,
    encoding: 'utf8',
  })
  return head.status !== 0
}

/**
 * The branch-or-detached description used in the block message.
 */
export function describeHead(cwd: string): string {
  const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd,
    encoding: 'utf8',
  })
  return typeof sha.stdout === 'string' && sha.stdout.trim()
    ? sha.stdout.trim()
    : 'unknown'
}

export const hook = defineHook({
  check: bashGuard((command, payload) => {
    const cwd = payload.cwd
    if (!cwd) {
      return undefined
    }
    const gitCommands = commandsFor(command, 'git')
    const writes = gitCommands.some(cmd => writesHistory(cmd.args))
    if (!writes || !headIsDetached(cwd)) {
      return undefined
    }
    return block(
      `detached-head-write-guard: HEAD is detached at ${describeHead(cwd)} in ${cwd}.\n` +
        'A commit here lands on no branch: no push carries it and `git log main` never shows it.\n' +
        'fix: rerun with an explicit `cd <primary checkout>;`.',
    )
  }),
  bypass: ['detached-head-write'],
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
