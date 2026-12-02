import fs from 'node:fs/promises'

import { parseWorktreePorcelain, WORKTREE_LIST_ARGS } from '../git/worktree.mts'
import { inspectWorktreeSubmoduleRemoval } from './submodules.mts'

import type { WorktreeEntry } from './policy.mts'
import type { WorktreeCommand } from './safety.mts'

export interface WorktreeRemovalConfig {
  readonly discardReviewed?: boolean | undefined
  readonly deadline: number
  readonly entry: WorktreeEntry
  readonly repoRoot: string
  readonly run: WorktreeCommand
}

export interface WorktreeRemovalResult {
  readonly detail: string
  readonly status: 'failed' | 'recovered' | 'removed' | 'unchanged'
}

interface WorktreePathIdentity {
  readonly device: number
  readonly inode: number
}

type WorktreePathState =
  | { readonly identity: WorktreePathIdentity; readonly status: 'directory' }
  | { readonly status: 'missing' | 'unsafe' }

async function readPathState(
  candidatePath: string,
): Promise<WorktreePathState> {
  try {
    const metadata = await fs.lstat(candidatePath)
    return metadata.isDirectory() && !metadata.isSymbolicLink()
      ? {
          identity: { device: metadata.dev, inode: metadata.ino },
          status: 'directory',
        }
      : { status: 'unsafe' }
  } catch (error) {
    return {
      status:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'missing'
          : 'unsafe',
    }
  }
}

async function readPathIdentity(
  candidatePath: string,
): Promise<WorktreePathIdentity | undefined> {
  const state = await readPathState(candidatePath)
  return state.status === 'directory' ? state.identity : undefined
}

function pathIdentityMatches(
  left: WorktreePathIdentity,
  right: WorktreePathIdentity | undefined,
): boolean {
  return left.device === right?.device && left.inode === right?.inode
}

async function removalCompleted(
  config: WorktreeRemovalConfig,
): Promise<boolean> {
  const listed = await config.run(WORKTREE_LIST_ARGS, config.repoRoot)
  if (listed.code !== 0 || Date.now() >= config.deadline) {
    return false
  }
  const registered = [...parseWorktreePorcelain(listed.stdout)].some(
    candidate => candidate.path === config.entry.path,
  )
  return (
    !registered && (await readPathState(config.entry.path)).status === 'missing'
  )
}

async function registrationMatches(
  config: WorktreeRemovalConfig,
): Promise<boolean> {
  const listed = await config.run(WORKTREE_LIST_ARGS, config.repoRoot)
  if (listed.code !== 0 || Date.now() >= config.deadline) {
    return false
  }
  const matches = [...parseWorktreePorcelain(listed.stdout)].filter(
    candidate => candidate.path === config.entry.path,
  )
  return (
    matches.length === 1 &&
    !matches[0]?.locked &&
    !matches[0]?.prunable &&
    matches[0]?.head === config.entry.head &&
    matches[0]?.branch === config.entry.branch
  )
}

async function snapshotMatches(
  config: WorktreeRemovalConfig,
): Promise<boolean> {
  const expectedHead = config.entry.head
  if (!expectedHead || Date.now() >= config.deadline) {
    return false
  }
  const head = await config.run(
    ['rev-parse', '--verify', 'HEAD'],
    config.entry.path,
  )
  if (config.discardReviewed) {
    return (
      head.code === 0 &&
      head.stdout.trim() === expectedHead &&
      Date.now() < config.deadline
    )
  }
  const index = await config.run(
    ['diff-index', '--cached', '--quiet', expectedHead, '--'],
    config.entry.path,
  )
  return (
    head.code === 0 &&
    head.stdout.trim() === expectedHead &&
    index.code === 0 &&
    Date.now() < config.deadline
  )
}

async function worktreeSnapshotMatches(
  config: WorktreeRemovalConfig,
  identity: WorktreePathIdentity,
): Promise<boolean> {
  return (
    (await registrationMatches(config)) &&
    pathIdentityMatches(identity, await readPathIdentity(config.entry.path)) &&
    (await snapshotMatches(config)) &&
    pathIdentityMatches(identity, await readPathIdentity(config.entry.path))
  )
}

async function recoverInterruptedRemoval(
  config: WorktreeRemovalConfig,
  identity: WorktreePathIdentity,
): Promise<'recovered' | 'unchanged' | undefined> {
  if (!(await worktreeSnapshotMatches(config, identity))) {
    return undefined
  }
  const deleted = await config.run(
    ['ls-files', '--deleted', '-z'],
    config.entry.path,
  )
  if (deleted.code !== 0 || Date.now() >= config.deadline) {
    return undefined
  }
  if (deleted.stdout) {
    const restored = await config.run(
      ['checkout-index', '--stdin', '-z'],
      config.entry.path,
      'git',
      deleted.stdout,
    )
    if (restored.code !== 0 || Date.now() >= config.deadline) {
      return undefined
    }
  }
  const status = await config.run(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    config.entry.path,
  )
  const unchanged =
    status.code === 0 &&
    !status.stdout &&
    (await worktreeSnapshotMatches(config, identity)) &&
    Date.now() < config.deadline
  return unchanged ? (deleted.stdout ? 'recovered' : 'unchanged') : undefined
}

export async function removeWorktreeRecoverably(
  config: WorktreeRemovalConfig,
): Promise<WorktreeRemovalResult> {
  const identity = await readPathIdentity(config.entry.path)
  if (!identity || !(await worktreeSnapshotMatches(config, identity))) {
    return {
      detail: 'pre-removal snapshot could not be verified',
      status: 'failed',
    }
  }
  const submodules = await verifySubmoduleRemoval(config, identity)
  if (submodules === 'unsafe') {
    return {
      detail:
        'Submodule removal safety could not be verified; worktree retained',
      status: 'failed',
    }
  }
  const removed = await config.run(
    [
      'worktree',
      'remove',
      ...(submodules === 'force' ? ['--force'] : []),
      '--',
      config.entry.path,
    ],
    config.repoRoot,
  )
  if (removed.code === 0) {
    return (await removalCompleted(config))
      ? { detail: '', status: 'removed' }
      : {
          detail: 'Git removal completion could not be verified',
          status: 'failed',
        }
  }
  if (config.discardReviewed) {
    return {
      detail: `Git removal failed; recheck the candidate before retrying (exit ${removed.code}; ${removed.stderr.trim()})`,
      status: 'failed',
    }
  }
  const recovery = await recoverInterruptedRemoval(config, identity)
  if (recovery === 'recovered') {
    return {
      detail: 'Git removal failed; missing tracked files restored',
      status: 'recovered',
    }
  }
  if (recovery === 'unchanged') {
    return {
      detail: `Git removal failed; worktree remains unchanged (exit ${removed.code}; ${removed.stderr.trim()})`,
      status: 'unchanged',
    }
  }
  return {
    detail: `Git removal failed and recovery was incomplete (exit ${removed.code}; ${removed.stderr.trim()})`,
    status: 'failed',
  }
}

async function verifySubmoduleRemoval(
  config: WorktreeRemovalConfig,
  identity: WorktreePathIdentity,
): Promise<'force' | 'ordinary' | 'unsafe'> {
  const removal = {
    candidatePath: config.entry.path,
    deadline: config.deadline,
    run: config.run,
  }
  const safety = await inspectWorktreeSubmoduleRemoval(removal)
  if (safety === 'unsafe') {
    return 'unsafe'
  }
  if (safety !== 'force' && !config.discardReviewed) {
    return 'ordinary'
  }
  const status = await config.run(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    config.entry.path,
  )
  if (
    status.code !== 0 ||
    (status.stdout && !config.discardReviewed) ||
    !(await worktreeSnapshotMatches(config, identity)) ||
    (await inspectWorktreeSubmoduleRemoval(removal)) === 'unsafe'
  ) {
    return 'unsafe'
  }
  return 'force'
}
