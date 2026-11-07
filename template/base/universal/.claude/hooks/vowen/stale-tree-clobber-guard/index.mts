#!/usr/bin/env node

import { existsSync } from 'node:fs'
import path from 'node:path'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import {
  extractCommitMessage,
  gitCommitSegments,
  isGitCommit,
} from '../_shared/commit-command.mts'
import { extractGitCwd } from '../_shared/git-cwd.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { isKeelSyncCommand } from '../_shared/shell-command.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { squashSentinelAllows } from '../_shared/squash-sentinel.mts'
import { operatorBypassPresent } from '../_shared/transcript.mts'

import type { ToolCallPayload } from '../_shared/payload.mts'

// Every block path runs through `isGitCommit`, which short-circuits unless
// the raw command contains `git` — a command with no `git` can never block.
export const triggers: readonly string[] = ['git']

const BYPASS_PHRASES = ['Allow stale-tree bypass'] as const

// A change must drop at least this many lines HEAD has before it reads as a
// reversion rather than an ordinary edit. Both action.yml clobbers dropped 71.
export const MIN_DELETED_LINES = 10

// ...and put back no more than this share of them. Both action.yml clobbers
// put back 9 lines against 71 removed (0.13). A rewrite that replaces content
// roughly line-for-line is an edit, not a reversion.
export const MAX_ADD_RATIO = 0.25

// How far back to look for a byte-identical older version of the path.
// Shallow on purpose: history here flattens, so a deep walk buys nothing and
// costs one git process per commit.
export const HISTORY_LOOKBACK = 40

export interface StaleCandidate {
  readonly added: number
  readonly deleted: number
  readonly path: string
  readonly rolledBackTo: string | undefined
}

function git(repoDir: string, args: readonly string[]): string | undefined {
  const result = spawnSync('git', [...args], {
    cwd: repoDir,
    timeout: spawnTimeoutMs(5000),
  })
  if (result.status !== 0) {
    return undefined
  }
  return String(result.stdout)
}

export function getRepoDir(command: string, cwd?: string | undefined): string {
  return extractGitCwd(command, { cwd, subcommand: ['add', 'commit'] })
}

/**
 * True when a `git revert` is mid-flight, the one case where staging an older
 * blob is the whole point. Resolved through `rev-parse --git-path` so a linked
 * worktree's per-worktree gitdir wins.
 */
export function isRevertInProgress(repoDir: string): boolean {
  const out = git(repoDir, ['rev-parse', '--git-path', 'REVERT_HEAD'])
  if (out === undefined) {
    return false
  }
  const gitPath = out.trim()
  if (!gitPath) {
    return false
  }
  return existsSync(
    path.isAbsolute(gitPath) ? gitPath : path.join(repoDir, gitPath),
  )
}

/**
 * Paths named as a pathspec on the `git commit` itself — `-o`/`--only <p>`, or
 * everything after `--`. A pathspec-limited commit records ONLY those paths, so
 * a stale blob sitting elsewhere in the shared index belongs to another session
 * and must not block this commit. An empty result means the commit takes the
 * whole index.
 */
export function commitPathspec(command: string): string[] {
  const paths: string[] = []
  for (const segment of gitCommitSegments(command)) {
    const { args } = segment
    const commitIndex = args.findIndex(a => a === 'commit')
    if (commitIndex === -1) {
      continue
    }
    const rest = args.slice(commitIndex + 1)
    const separator = rest.indexOf('--')
    if (separator !== -1) {
      const afterSeparator = rest.slice(separator + 1)
      for (let i = 0, { length } = afterSeparator; i < length; i += 1) {
        paths.push(afterSeparator[i]!)
      }
    }
    const scan = separator === -1 ? rest : rest.slice(0, separator)
    for (let i = 0, { length } = scan; i < length; i += 1) {
      if (scan[i] === '--only' || scan[i] === '-o') {
        const value = scan[i + 1]
        if (value !== undefined && !value.startsWith('-')) {
          paths.push(value)
          i += 1
        }
      }
    }
  }
  return paths
}

/**
 * Staged modifications whose diff against HEAD reads as a reversion:
 * deletion-dominant per MIN_DELETED_LINES / MAX_ADD_RATIO. Additions,
 * deletions, renames and binaries are all out of scope — only an in-place
 * content rollback can silently lose someone else's landed work.
 */
export function listRevertingCandidates(repoDir: string): StaleCandidate[] {
  const numstat = git(repoDir, [
    'diff',
    '--cached',
    '--numstat',
    '--diff-filter=M',
  ])
  if (numstat === undefined) {
    return []
  }
  const candidates: StaleCandidate[] = []
  const lines = numstat.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const parts = lines[i]!.split('\t')
    if (parts.length < 3) {
      continue
    }
    const rawAdded = parts[0]!
    const rawDeleted = parts[1]!
    const filePath = parts[2]!
    // `-` in either column marks a binary blob — no line semantics to reason
    // about, and a byte compare would flag every recompressed asset.
    if (rawAdded === '-' || rawDeleted === '-') {
      continue
    }
    const added = Number(rawAdded)
    const deleted = Number(rawDeleted)
    if (!Number.isFinite(added) || !Number.isFinite(deleted)) {
      continue
    }
    if (deleted < MIN_DELETED_LINES || added > deleted * MAX_ADD_RATIO) {
      continue
    }
    candidates.push({ added, deleted, path: filePath, rolledBackTo: undefined })
  }
  return candidates
}

/**
 * Corroboration for one path. `sha` is the short SHA of an older commit whose
 * version of `filePath` is byte-identical to what is staged now, within
 * HISTORY_LOOKBACK — proof of a rollback rather than an inference.
 * `hasHistory` is false when the lookback found no prior version at all, which
 * is what a freshly squashed history looks like.
 */
export function findHistoricalMatch(
  repoDir: string,
  filePath: string,
): { hasHistory: boolean; sha: string | undefined } {
  const stagedBlob = git(repoDir, ['rev-parse', `:${filePath}`])?.trim()
  if (!stagedBlob) {
    return { hasHistory: false, sha: undefined }
  }
  const log = git(repoDir, [
    'rev-list',
    `--max-count=${HISTORY_LOOKBACK}`,
    'HEAD',
    '--',
    filePath,
  ])
  const commits = (log ?? '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
  // commits[0] produced HEAD's version, so a PRIOR version needs 2+ entries.
  const prior = commits.slice(1)
  for (let i = 0, { length } = prior; i < length; i += 1) {
    const commit = prior[i]!
    const blob = git(repoDir, ['rev-parse', `${commit}:${filePath}`])?.trim()
    if (blob && blob === stagedBlob) {
      return { hasHistory: true, sha: commit.slice(0, 9) }
    }
  }
  return { hasHistory: prior.length > 0, sha: undefined }
}

function isExemptCommitCommand(command: string): boolean {
  if (!isGitCommit(command)) {
    return true
  }
  if (isKeelSyncCommand(command) || squashSentinelAllows(command)) {
    return true
  }
  const message = extractCommitMessage(command)
  return !!message && /^revert/i.test(message.trimStart())
}

function narrowToCommitPathspec(
  candidates: readonly StaleCandidate[],
  command: string,
): StaleCandidate[] {
  const pathspec = commitPathspec(command)
  if (pathspec.length === 0) {
    return [...candidates]
  }
  const named = new Set(pathspec.map(p => path.normalize(p)))
  return candidates.filter(c => named.has(path.normalize(c.path)))
}

function flagStaleCandidates(
  repoDir: string,
  candidates: readonly StaleCandidate[],
): StaleCandidate[] {
  const flagged: StaleCandidate[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    const { sha } = findHistoricalMatch(repoDir, candidate.path)
    if (sha) {
      flagged.push({ ...candidate, rolledBackTo: sha })
    }
  }
  return flagged
}

function formatStaleTreeBlock(flagged: readonly StaleCandidate[]): string {
  const paths = flagged
    .slice(0, 4)
    .map(candidate => `${candidate.path} (${candidate.rolledBackTo})`)
    .join(', ')
  return [
    `stale-tree-clobber-guard: staged content matches an older blob in ${flagged.length} path(s): ${paths}.`,
    'Expected a forward edit; the staged diff removes newer content.',
    'Inspect the staged diff and fix forward before committing.',
  ].join('\n')
}

export function checkCommand(command: string, payload: ToolCallPayload) {
  if (isExemptCommitCommand(command)) {
    return undefined
  }
  const repoDir = getRepoDir(command, payload.cwd)
  if (isRevertInProgress(repoDir)) {
    return undefined
  }
  const staged = listRevertingCandidates(repoDir)
  if (staged.length === 0) {
    return undefined
  }
  const candidates = narrowToCommitPathspec(staged, command)
  if (candidates.length === 0) {
    return undefined
  }
  const flagged = flagStaleCandidates(repoDir, candidates)
  if (flagged.length === 0) {
    return undefined
  }
  const transcriptPath = payload.transcript_path
  if (
    transcriptPath &&
    operatorBypassPresent(transcriptPath, BYPASS_PHRASES, {
      lookbackUserTurns: 3,
    })
  ) {
    return undefined
  }
  return block(formatStaleTreeBlock(flagged))
}

export const check = bashGuard(checkCommand)

export const hook = defineHook({
  bypass: ['stale-tree'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
