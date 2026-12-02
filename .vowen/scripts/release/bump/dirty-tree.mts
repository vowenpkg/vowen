/**
 * @file Scoped dirty working-tree inspection with an explicit policy enum
 *   (`clean-required` vs `allow-unrelated-dirty`). Designed so clean releases
 *   run via `run.mts` and scoped dirty-tree releases run via a dedicated
 *   `run-dirty.mts` script rather than adding a `--dirty` flag.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { runCapture } from '../../registry/shared.mts'

import type { BumpGitRunner } from './transaction.mts'

export const DIRTY_TREE_POLICIES = Object.freeze({
  CLEAN_REQUIRED: 'clean-required',
  ALLOW_UNRELATED_DIRTY: 'allow-unrelated-dirty',
} as const)

export type DirtyTreePolicy =
  (typeof DIRTY_TREE_POLICIES)[keyof typeof DIRTY_TREE_POLICIES]

export type DirtyTreeVerdict =
  | { readonly kind: 'clean' }
  | {
      readonly kind: 'busy'
      readonly operation: string
      readonly message: string
    }
  | {
      readonly kind: 'dirty'
      readonly files: readonly string[]
      readonly message: string
    }

const IN_PROGRESS_GIT_MARKERS: ReadonlyArray<
  readonly [marker: string, operation: string]
> = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
]

async function defaultGitExec(
  args: readonly string[],
  cwd: string,
): Promise<{ readonly code: number; readonly stdout: string }> {
  const result = await runCapture('git', [...args], cwd)
  return { code: result.code, stdout: result.stdout }
}

function toPosixRelative(top: string, filePath: string): string {
  const relative = path.isAbsolute(filePath)
    ? path.relative(top, filePath)
    : filePath
  return relative.split(path.sep).join('/')
}

/**
 * Detect an in-progress git operation (merge, rebase, cherry-pick, revert, or
 * bisect) in the repository containing `top`.
 */
export async function detectInProgressGitOperation(
  top: string,
  gitExec: BumpGitRunner = defaultGitExec,
): Promise<string | undefined> {
  const gitDirResult = await gitExec(['rev-parse', '--git-dir'], top)
  if (gitDirResult.code !== 0 || !gitDirResult.stdout.trim()) {
    return undefined
  }
  const gitDir = path.resolve(top, gitDirResult.stdout.trim())
  for (const [marker, operation] of IN_PROGRESS_GIT_MARKERS) {
    if (existsSync(path.join(gitDir, marker))) {
      return operation
    }
  }
  return undefined
}

/**
 * List tracked files with staged or unstaged modifications relative to `HEAD`.
 */
export async function listDirtyTrackedFiles(
  top: string,
  gitExec: BumpGitRunner = defaultGitExec,
): Promise<string[]> {
  const [unstaged, staged] = await Promise.all([
    gitExec(['diff', '--name-only'], top),
    gitExec(['diff', '--cached', '--name-only'], top),
  ])
  const dirty = new Set<string>()
  for (const result of [unstaged, staged]) {
    if (result.code !== 0) {
      continue
    }
    for (const line of result.stdout.split(/\r?\n/u)) {
      const file = line.trim()
      if (file) {
        dirty.add(file)
      }
    }
  }
  return [...dirty].toSorted()
}

/**
 * Inspect the working tree against `policy`:
 *
 * - Always rejects an in-progress merge, rebase, cherry-pick, revert, or bisect.
 * - Under `clean-required`, any modified tracked file fails validation and points
 *   to the dedicated `run-dirty.mts` script.
 * - Under `allow-unrelated-dirty`, only dirty tracked files that intersect the
 *   release's read/write set (`releaseFiles`) fail validation; unrelated dirty
 *   files stay untouched and out of the release commit.
 */
export async function inspectDirtyTree(config: {
  readonly top: string
  readonly releaseFiles: readonly string[]
  readonly policy: DirtyTreePolicy
  readonly gitExec?: BumpGitRunner | undefined
}): Promise<DirtyTreeVerdict> {
  const { gitExec = defaultGitExec, policy, releaseFiles, top } = config
  const busyOperation = await detectInProgressGitOperation(top, gitExec)
  if (busyOperation) {
    return {
      kind: 'busy',
      operation: busyOperation,
      message: `A ${busyOperation} is in progress; finish it first`,
    }
  }

  let dirty = await listDirtyTrackedFiles(top, gitExec)
  if (policy === DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY) {
    const scopedInputs = new Set(
      releaseFiles.map(file => toPosixRelative(top, file)),
    )
    dirty = dirty.filter(file => scopedInputs.has(file))
  }

  if (dirty.length === 0) {
    return { kind: 'clean' }
  }

  const list = dirty.join('\n')
  const message =
    policy === DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY
      ? `A release reads or writes these files; commit or stash their changes first:\n${list}`
      : `Commit or stash the changes to tracked files first, or run node .vowen/scripts/release/bump/run-dirty.mts:\n${list}`
  return { kind: 'dirty', files: dirty, message }
}
