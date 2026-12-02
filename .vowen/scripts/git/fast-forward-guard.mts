import { lstatSync } from 'node:fs'
import path from 'node:path'

import { gitSync } from './exec.mts'

export interface FastForwardGuard {
  readonly expectedBranch?: string | undefined
  readonly expectedHead?: string | undefined
  readonly requireClean?: boolean | undefined
}

function runGuardGit(repoDir: string, args: string[]): Buffer {
  const result = gitSync(args, { cwd: repoDir, stdioString: false })
  if (result.status !== 0) {
    throw new Error('Landing target guard could not verify the checkout.')
  }
  return Buffer.from(result.stdout ?? '')
}

export function assertFastForwardGuard(
  repoDir: string,
  guard: FastForwardGuard,
): void {
  const head = runGuardGit(repoDir, ['rev-parse', 'HEAD']).toString().trim()
  const branch = guard.expectedBranch
    ? runGuardGit(repoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
        .toString()
        .trim()
    : undefined
  if (
    (guard.expectedHead && head !== guard.expectedHead) ||
    (guard.expectedBranch && branch !== guard.expectedBranch)
  ) {
    throw new Error('Landing target checkout changed before fast-forward.')
  }
  if (guard.requireClean) {
    if (
      runGuardGit(repoDir, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
      ]).length
    ) {
      throw new Error('Landing target checkout is not clean.')
    }
  }
  const gitDir = runGuardGit(repoDir, ['rev-parse', '--absolute-git-dir'])
    .toString()
    .trim()
  for (const marker of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'index.lock',
  ]) {
    try {
      lstatSync(path.join(gitDir, marker))
      throw new Error('Landing target has a Git operation in progress.')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
