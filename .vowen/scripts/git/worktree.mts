import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmdirSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { gitSync } from './exec.mts'

export interface GitWorktree {
  readonly bare: boolean
  readonly branch: string | undefined
  readonly detached: boolean
  readonly head: string | undefined
  readonly locked: boolean
  readonly lockReason: string | undefined
  readonly main: boolean
  readonly path: string
  readonly prunable: boolean
  readonly prunableReason: string | undefined
}

export const WORKTREE_SCRATCH_DIR_NAME = 'socket-vowen-worktrees'
export const WORKTREE_LIST_ARGS = [
  'worktree',
  'list',
  '--porcelain',
  '-z',
] as const
export const parseWorktreePorcelain = parseGitWorktreePorcelain
export type WorktreeEntry = GitWorktree

export function resolveWorktreePath(value: string): string {
  const absolute = path.resolve(value)
  try {
    return realpathSync(absolute).replaceAll('\\', '/')
  } catch {
    return absolute.replaceAll('\\', '/')
  }
}
export function splitPorcelainLines(value: string): string[] {
  return value.includes('\0') ? value.split('\0') : value.split(/\r?\n/)
}
export function sanitizeWorktreeLabel(label: string): string {
  return (
    label
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 40) || 'task'
  )
}
export function getGitWorktreeTmpDir(namespace: string): string {
  const dir = path.join(os.tmpdir(), sanitizeWorktreeLabel(namespace))
  mkdirSync(dir, { recursive: true })
  return resolveWorktreePath(dir)
}
export function createGitWorktreeTmpDir(
  namespace: string,
  label: string,
): string {
  return resolveWorktreePath(
    mkdtempSync(
      path.join(
        getGitWorktreeTmpDir(namespace),
        `${sanitizeWorktreeLabel(label)}-`,
      ),
    ),
  )
}
export function parseGitWorktreePorcelain(
  porcelain: string,
): readonly GitWorktree[] {
  const out: GitWorktree[] = []
  let current: Record<string, string | boolean> | undefined
  const flush = () => {
    if (!current) {
      return
    }
    const worktreePath = current.worktree
    if (typeof worktreePath === 'string' && worktreePath) {
      const locked = current.locked,
        prunable = current.prunable
      const branch = current.branch
      out.push({
        bare: current.bare === true,
        branch:
          typeof branch === 'string'
            ? branch.replace(/^refs\/heads\//, '')
            : undefined,
        detached: current.detached === true,
        head: typeof current.HEAD === 'string' ? current.HEAD : undefined,
        locked: locked !== undefined,
        lockReason: typeof locked === 'string' && locked ? locked : undefined,
        main: out.length === 0,
        path: resolveWorktreePath(worktreePath),
        prunable: prunable !== undefined,
        prunableReason:
          typeof prunable === 'string' && prunable ? prunable : undefined,
      })
    }
    current = undefined
  }
  for (const line of splitPorcelainLines(porcelain)) {
    if (!line) {
      flush()
      continue
    }
    current ??= Object.create(null) as Record<string, string | boolean>
    const space = line.indexOf(' ')
    current[space === -1 ? line : line.slice(0, space)] =
      space === -1 ? true : line.slice(space + 1)
  }
  flush()
  return out
}
export function listGitWorktreesSync(repoRoot: string): readonly GitWorktree[] {
  const result = gitSync(['-C', repoRoot, ...WORKTREE_LIST_ARGS])
  return result.status === 0
    ? parseGitWorktreePorcelain(String(result.stdout ?? ''))
    : []
}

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
    // oxlint-disable-next-line vowen/prefer-safe-delete -- empty owned dir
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
