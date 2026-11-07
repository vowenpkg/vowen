#!/usr/bin/env node
// Claude Code PreToolUse hook — mass-delete-guard.
//
// Blocks a `git commit` whose STAGED tree would delete a catastrophic
// fraction of the repo: ≥ 50 deleted files, OR > 75% of the tree's tracked
// files. That shape is almost never an intentional change — it's a clobbered
// index: a `git read-tree`, a `git commit` fired against a near-empty or
// foreign index, a stray rename/test artifact left in the worktree, or a
// misfired scripted commit. The commit lands a tree with a handful of files
// and tens of thousands of deletions; if it gets pushed, recovery is ugly.
//
// Why a guard and not just "be careful": a session committed
// `2396 files / 329k deletions` from a 1-file index TWICE in a row (the second
// on top of the first), and only recovered because nothing had been pushed —
// `git reset --mixed` to the prior good commit, worktree intact. A pre-commit
// gate catches it before the bad commit exists.
//
// Detection: on a `git commit`, list staged deletions
// (`git diff --cached --diff-filter=D --name-only`), set aside the benign
// untrackings (see _shared/benign-untracking.mts — a path still on disk that
// git ignores, the `git rm --cached` signature), and weigh only the remainder
// against the tree's tracked file count (`git ls-files`). Block when those
// deletions ≥ DELETE_FLOOR or deletions / max(tracked, 1) > DELETE_RATIO.
//
// Fails OPEN on any hook error (exit 0 + stderr note) — a guard bug must never
// block commits.
//
// Bypass:
//   - `Allow mass-delete bypass` in a recent user turn — for a genuine large
//     removal, dropping a vendored tree, deleting a retired package.
//   - `KEEL_SYNC=1` prefix — cascade commits legitimately replace whole
//     keel dirs and are trusted.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Bash",
//     "tool_input": { "command": "..." },
//     "transcript_path": "/.../session.jsonl" }

import { existsSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import type { StagedDeletionSplit } from '../_shared/benign-untracking.mts'
import {
  describeBenignUntrackings,
  ignoredAmong,
  splitStagedDeletions,
} from '../_shared/benign-untracking.mts'
import { isGitCommit } from '../_shared/commit-command.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { isKeelSyncCommand } from '../_shared/shell-command.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { squashSentinelAllows } from '../_shared/squash-sentinel.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { verdictLine } from '../_shared/verdict.mts'

const BYPASS_PHRASES = ['Allow mass-delete bypass'] as const

// Pre-flight triggers: the dispatcher skips importing this guard unless the raw
// payload contains one of these substrings. The guard can only ever block when
// `isGitCommit(command)` is true, and that detection (the shared
// `_shared/commit-command.mts` segment parse) requires `commit` as the
// subcommand verb of a real `git` segment. So `commit` is a necessary
// substring of every blocking command — safe to gate on.
export const triggers: readonly string[] = ['commit']

// A commit deleting at least this many files is catastrophic regardless of
// repo size — catches a wipe in a large repo where the ratio alone wouldn't
// trip until far too late.
const DELETE_FLOOR = 50
// …or deleting more than this fraction of the tracked tree — catches a wipe
// in a small repo where 50 files is most of it.
const DELETE_RATIO = 0.75

export function getRepoDir(): string {
  return resolveProjectPath()
}

export { isGitCommit }

/**
 * Paths staged for DELETION in the index (vs HEAD).
 */
export function stagedDeletionPaths(repoDir: string): string[] {
  const r = spawnSync(
    'git',
    ['diff', '--cached', '--diff-filter=D', '--name-only'],
    { cwd: repoDir, timeout: spawnTimeoutMs(5000) },
  )
  if (r.status !== 0) {
    return []
  }
  return String(r.stdout)
    .split(/\r?\n/)
    .map((s: string) => s.trim())
    .filter(Boolean)
}

/**
 * Split staged deletions, setting aside the ones explained by untracking a
 * still-present gitignored path. Only the remainder is wipe-shaped.
 */
export function splitDeletions(
  repoDir: string,
  paths: readonly string[],
): StagedDeletionSplit {
  const ignored = ignoredAmong(paths, stdin => {
    const r = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoDir,
      input: stdin,
      timeout: spawnTimeoutMs(5000),
    })
    return {
      __proto__: null,
      status: r.status ?? undefined,
      stdout: String(r.stdout ?? ''),
    }
  })
  return splitStagedDeletions(paths, ignored, relPath =>
    existsSync(path.join(repoDir, relPath)),
  )
}

/**
 * Count files tracked in HEAD's tree, the denominator for the ratio test.
 */
export function countTrackedFiles(repoDir: string): number {
  const r = spawnSync('git', ['ls-files'], {
    cwd: repoDir,
    timeout: spawnTimeoutMs(5000),
  })
  if (r.status !== 0) {
    return 0
  }
  return String(r.stdout)
    .split(/\r?\n/)
    .map((s: string) => s.trim())
    .filter(Boolean).length
}

/**
 * Decide whether a staged deletion count is catastrophic for a tree of the
 * given size. Returns the reason string when it is, or undefined.
 */
export function catastrophicReason(
  deletions: number,
  tracked: number,
): string | undefined {
  if (deletions >= DELETE_FLOOR) {
    return `${deletions} files staged for deletion (≥ ${DELETE_FLOOR})`
  }
  const ratio = deletions / Math.max(tracked, 1)
  if (ratio > DELETE_RATIO) {
    return `${deletions} of ${tracked} tracked files staged for deletion (> ${Math.round(
      DELETE_RATIO * 100,
    )}%)`
  }
  return undefined
}

export const check = bashGuard((command, payload) => {
  if (!isGitCommit(command)) {
    return undefined
  }
  // Cascade commits legitimately replace whole keel directories; the
  // KEEL_SYNC sentinel marks a trusted cascade run (same opt-in the
  // no-revert / overeager-staging guards honor).
  if (isKeelSyncCommand(command)) {
    return undefined
  }
  // The squashing-history collapse commit deletes files removed since the root
  // commit; the hardened SQUASH_HISTORY=1 sentinel authorizes it, no phrase.
  if (squashSentinelAllows(command)) {
    return undefined
  }

  const repoDir = getRepoDir()
  const staged = stagedDeletionPaths(repoDir)
  if (staged.length === 0) {
    return undefined
  }
  // Untracking ignored files (`git rm --cached`) stages a deletion per path
  // and is routinely hundreds at once; only wipe-shaped deletions count.
  const split = splitDeletions(repoDir, staged)
  const deletions = split.clobberish.length
  if (deletions === 0) {
    return undefined
  }
  const tracked = countTrackedFiles(repoDir)
  const reason = catastrophicReason(deletions, tracked)
  if (!reason) {
    return undefined
  }
  const excused = describeBenignUntrackings(split)

  const transcriptPath = payload.transcript_path
  if (
    transcriptPath &&
    bypassPhrasePresent(transcriptPath, BYPASS_PHRASES, {
      lookbackUserTurns: 3,
    })
  ) {
    return undefined
  }

  return block(
    [
      verdictLine(
        'block',
        'mass-delete-guard',
        'this commit would wipe most of the repo - a clobbered index, not an intentional change.',
      ),
      `  ${reason}.${excused ? ` ${excused}` : ''}`,
      'fix: check `git status` + `git diff --cached --stat | tail -1`; if the index is wrong, `git reset --mixed HEAD` and stage only what you meant (intentional? type "Allow mass-delete bypass").',
      '',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['mass-delete'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
