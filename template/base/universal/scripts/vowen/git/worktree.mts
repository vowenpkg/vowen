import {
  createGitWorktreeTmpDir,
  getGitWorktreeTmpDir,
  GIT_WORKTREE_LIST_ARGS,
  listGitWorktreesSync,
  parseGitWorktreePorcelain,
  resolveWorktreePath,
  splitPorcelainLines,
} from '@fleet/lib-stable/git/worktree'

import { lstatSync, rmdirSync } from 'node:fs'

import { gitSync } from './exec.mts'

import type { GitWorktree } from '@fleet/lib-stable/git/worktree'

export const WORKTREE_SCRATCH_DIR_NAME = 'socket-keel-worktrees'
export const WORKTREE_LIST_ARGS = GIT_WORKTREE_LIST_ARGS
export const parseWorktreePorcelain = parseGitWorktreePorcelain
export { resolveWorktreePath, splitPorcelainLines }
export type WorktreeEntry = GitWorktree

const worktreeReservations = new Map<string, { dev: number; ino: number }>()

export function worktreeScratchDir(): string {
  return getGitWorktreeTmpDir(WORKTREE_SCRATCH_DIR_NAME)
}

export function worktreePathFor(label: string): string {
  const directory = createGitWorktreeTmpDir(WORKTREE_SCRATCH_DIR_NAME, label)
  const { dev, ino } = lstatSync(directory)
  worktreeReservations.set(directory, { dev, ino })
  return directory
}

export function isOwnedWorktreePath(directory: string): boolean {
  const key = resolveWorktreePath(directory)
  const expected = worktreeReservations.get(key)
  if (!expected) {
    return false
  }
  const stat = lstatSync(key, { throwIfNoEntry: false })
  return (
    stat !== undefined &&
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    stat.dev === expected.dev &&
    stat.ino === expected.ino
  )
}

export function releaseWorktreeReservation(directory: string): boolean {
  const key = resolveWorktreePath(directory)
  if (!worktreeReservations.has(key)) {
    return false
  }
  if (!lstatSync(key, { throwIfNoEntry: false })) {
    worktreeReservations.delete(key)
    return true
  }
  if (!isOwnedWorktreePath(key)) {
    return false
  }
  try {
    // oxlint-disable-next-line keel/prefer-safe-delete -- empty owned dir
    rmdirSync(key)
    worktreeReservations.delete(key)
    return true
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'EEXIST' ||
      (error as NodeJS.ErrnoException).code === 'ENOTEMPTY'
    ) {
      return false
    }
    throw error
  }
}

export function listWorktrees(repoRoot: string): readonly WorktreeEntry[] {
  return listGitWorktreesSync(repoRoot)
}

export function findWorktree(
  repoRoot: string,
  worktreePath: string,
): WorktreeEntry | undefined {
  const wanted = resolveWorktreePath(worktreePath)
  return listWorktrees(repoRoot).find(entry => entry.path === wanted)
}

export function isRemovableWorktree(
  repoRoot: string,
  worktreePath: string,
): boolean {
  const found = findWorktree(repoRoot, worktreePath)
  return found !== undefined && !found.main && !found.locked
}

export type WorktreeRemovalOutcome =
  | 'removed'
  | 'git-refused'
  | 'locked'
  | 'main-worktree'
  | 'not-a-worktree'

export function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  options?: { readonly force?: boolean | undefined } | undefined,
): WorktreeRemovalOutcome {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const found = findWorktree(repoRoot, worktreePath)
  if (!found) {
    return 'not-a-worktree'
  }
  if (found.main) {
    return 'main-worktree'
  }
  if (found.locked) {
    return 'locked'
  }
  const args = ['-C', repoRoot, 'worktree', 'remove']
  if (opts.force === true) {
    args.push('--force')
  }
  args.push(found.path)
  return gitSync(args).status === 0 ? 'removed' : 'git-refused'
}
