import { REPO_ROOT } from '../paths.mts'
import path from 'node:path'

import {
  parseWorktreePorcelain,
  resolveWorktreePath,
  WORKTREE_LIST_ARGS,
} from '../git/worktree.mts'

import {
  readRetainedDirectoryIdentity,
  retainedFileIdentityMatches,
  validateRetainedPaths,
  verifyRetainedPathComponents,
} from './retained-files/path.mts'

import type { WorktreeCommand } from './safety.mts'
import type { RetainedFileIdentity } from './retained-files/path.mts'

export { validateRetainedPaths }
export { reconcileRetainedFiles } from './retained-files/reconcile.mts'

// Git object IDs contain 40 SHA-1 or 64 SHA-256 lowercase hexadecimal digits.
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u

export interface RetainedFileConfig {
  readonly candidatePath: string
  readonly deadline: number
  readonly expectedHead?: string | undefined
  readonly paths: readonly string[]
  readonly repoRoot: string
  readonly retainedRef: string
  readonly run: WorktreeCommand
}

export interface RetainedFileSnapshot {
  readonly identity?: RetainedFileIdentity | undefined
  readonly mode: string
  readonly objectId: string
  readonly path: string
  readonly present: boolean
}

export interface RetainedFileProof {
  readonly candidateIdentity: RetainedFileIdentity
  readonly head: string
  readonly paths: readonly RetainedFileSnapshot[]
  readonly retainedCommit: string
  readonly retainedRef: string
}

export interface RetainedFileInspection {
  readonly proof?: RetainedFileProof | undefined
  readonly reason?: string | undefined
}

export interface RetainedFileReconciliation {
  readonly removedPaths: readonly string[]
  readonly reason?: string | undefined
}

export function parseUntrackedStatus(raw: string): Set<string> | undefined {
  const untracked = new Set<string>()
  const records = raw.split('\0').filter(Boolean)
  for (let index = 0, { length } = records; index < length; index += 1) {
    const record = records[index]!
    if (!record.startsWith('?? ') || record.length <= 3) {
      return undefined
    }
    untracked.add(record.slice(3))
  }
  return untracked
}

export async function readCommit(
  config: RetainedFileConfig,
): Promise<{ head: string; retainedCommit: string } | undefined> {
  if (
    !/^refs\/heads\/[A-Za-z0-9._/-]+$/u.test(config.retainedRef) ||
    config.retainedRef.includes('..')
  ) {
    return undefined
  }
  const results = await Promise.all([
    config.run(
      ['rev-parse', '--verify', 'HEAD^{commit}'],
      config.candidatePath,
    ),
    config.run(
      ['rev-parse', '--verify', '--quiet', `${config.retainedRef}^{commit}`],
      config.repoRoot,
    ),
  ])
  const { 0: head, 1: retained } = results
  const headId = head.stdout.trim()
  const retainedCommit = retained.stdout.trim()
  if (
    head.code !== 0 ||
    retained.code !== 0 ||
    !OBJECT_ID.test(headId) ||
    !OBJECT_ID.test(retainedCommit) ||
    (config.expectedHead !== undefined && headId !== config.expectedHead) ||
    Date.now() >= config.deadline
  ) {
    return undefined
  }
  return { head: headId, retainedCommit }
}

async function readTreeEntry(
  config: RetainedFileConfig,
  commit: string,
  filePath: string,
): Promise<{ mode: string; objectId: string } | undefined> {
  const result = await config.run(
    [
      '--literal-pathspecs',
      'ls-tree',
      '-z',
      '--full-tree',
      commit,
      '--',
      filePath,
    ],
    config.repoRoot,
  )
  if (result.code !== 0 || Date.now() >= config.deadline) {
    return undefined
  }
  const records = result.stdout.split('\0').filter(Boolean)
  if (records.length !== 1) {
    return undefined
  }
  const separator = records[0]!.indexOf('\t')
  if (separator < 0 || records[0]!.slice(separator + 1) !== filePath) {
    return undefined
  }
  const fields = records[0]!.slice(0, separator).split(' ')
  const { 0: mode, 1: type, 2: objectId } = fields
  if (
    (mode !== '100644' && mode !== '100755') ||
    type !== 'blob' ||
    !objectId ||
    !OBJECT_ID.test(objectId)
  ) {
    return undefined
  }
  return { mode, objectId }
}

export async function fileMatchesBlob(
  config: RetainedFileConfig,
  filePath: string,
  objectId: string,
): Promise<boolean> {
  const result = await config.run(
    ['hash-object', '--no-filters', '--', filePath],
    config.candidatePath,
  )
  return (
    result.code === 0 &&
    OBJECT_ID.test(result.stdout.trim()) &&
    result.stdout.trim() === objectId &&
    Date.now() < config.deadline
  )
}

export async function hasNoFilterAttribute(
  config: RetainedFileConfig,
  filePath: string,
): Promise<boolean> {
  const result = await config.run(
    ['--literal-pathspecs', 'check-attr', '-z', 'filter', '--', filePath],
    config.candidatePath,
  )
  const parts = result.stdout.split('\0')
  return (
    result.code === 0 &&
    parts.length >= 3 &&
    (parts[2] === 'unset' || parts[2] === 'unspecified') &&
    Date.now() < config.deadline
  )
}

function retainedCandidateIsProtected(
  candidate: ReturnType<typeof parseWorktreePorcelain>[number] | undefined,
  primary: ReturnType<typeof parseWorktreePorcelain>[number] | undefined,
  currentPath: string,
  retainedRef: string,
): boolean {
  return (
    !candidate ||
    candidate.locked ||
    candidate.prunable ||
    candidate.main ||
    candidate.path === primary?.path ||
    (candidate.branch !== undefined &&
      `refs/heads/${candidate.branch}` === retainedRef) ||
    currentPath === candidate.path ||
    currentPath.startsWith(`${candidate.path}${path.sep}`)
  )
}

export function untrackedMatchesExpected(
  untracked: ReadonlySet<string> | undefined,
  expected: ReadonlySet<string>,
): boolean {
  return (
    untracked !== undefined &&
    untracked.size === expected.size &&
    [...untracked].every(filePath => expected.has(filePath))
  )
}

export async function stateStillSafeBeforeUnlink(
  config: RetainedFileConfig,
  proof: RetainedFileProof,
  expectedPresent: ReadonlySet<string>,
): Promise<boolean> {
  const results = await Promise.all([
    readCommit(config),
    config.run(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      config.candidatePath,
    ),
    config.run(WORKTREE_LIST_ARGS, config.repoRoot),
    config.run(
      ['merge-base', '--is-ancestor', proof.head, proof.retainedCommit],
      config.repoRoot,
    ),
  ])
  const { 0: commitState, 1: status, 2: worktrees, 3: contained } = results
  const untracked =
    status.code === 0 ? parseUntrackedStatus(status.stdout) : undefined
  const entries =
    worktrees.code === 0 ? parseWorktreePorcelain(worktrees.stdout) : []
  const candidatePath = resolveWorktreePath(config.candidatePath)
  const candidate = entries.find(entry => entry.path === candidatePath)
  const primary = entries[0]
  const currentPath = resolveWorktreePath(REPO_ROOT)
  const protectsCandidate =
    candidate?.head !== proof.head ||
    retainedCandidateIsProtected(
      candidate,
      primary,
      currentPath,
      config.retainedRef,
    )
  return (
    commitState?.head === proof.head &&
    commitState.retainedCommit === proof.retainedCommit &&
    status.code === 0 &&
    untrackedMatchesExpected(untracked, expectedPresent) &&
    worktrees.code === 0 &&
    !protectsCandidate &&
    contained.code === 0 &&
    Date.now() < config.deadline
  )
}

async function inspectFile(
  config: RetainedFileConfig,
  retainedCommit: string,
  filePath: string,
): Promise<RetainedFileSnapshot | undefined> {
  const treeEntry = await readTreeEntry(config, retainedCommit, filePath)
  const identity = await verifyRetainedPathComponents(
    config.candidatePath,
    filePath,
  )
  if (!treeEntry || identity === undefined || Date.now() >= config.deadline) {
    return undefined
  }
  if (
    identity !== 'missing' &&
    (((identity.mode & 0o111) === 0) !== (treeEntry.mode === '100644') ||
      !(await fileMatchesBlob(config, filePath, treeEntry.objectId)))
  ) {
    return undefined
  }
  if (identity !== 'missing') {
    const latestIdentity = await verifyRetainedPathComponents(
      config.candidatePath,
      filePath,
    )
    if (
      !latestIdentity ||
      latestIdentity === 'missing' ||
      !retainedFileIdentityMatches(identity, latestIdentity)
    ) {
      return undefined
    }
  }
  if (!(await hasNoFilterAttribute(config, filePath))) {
    return undefined
  }
  return {
    ...(identity !== 'missing' ? { identity } : {}),
    mode: treeEntry.mode,
    objectId: treeEntry.objectId,
    path: filePath,
    present: identity !== 'missing',
  }
}

export async function inspectAll(
  config: RetainedFileConfig,
): Promise<RetainedFileInspection> {
  const invalid = validateRetainedPaths(config.paths)
  if (invalid || config.paths.length === 0) {
    return { reason: invalid ?? 'no retained-file paths were selected' }
  }
  const commitState = await readCommit(config)
  if (!commitState) {
    return { reason: 'worktree HEAD or retained branch could not be pinned' }
  }
  const candidateIdentity = await readRetainedDirectoryIdentity(
    config.candidatePath,
  )
  if (!candidateIdentity) {
    return { reason: 'candidate worktree path is not a regular directory' }
  }
  const status = await config.run(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    config.candidatePath,
  )
  const untracked =
    status.code === 0 ? parseUntrackedStatus(status.stdout) : undefined
  const expected = new Set(config.paths)
  if (!untracked || [...untracked].some(filePath => !expected.has(filePath))) {
    return { reason: 'tracked dirt or unselected untracked content is present' }
  }
  const snapshots: RetainedFileSnapshot[] = []
  for (const filePath of config.paths) {
    const snapshot = await inspectFile(
      config,
      commitState.retainedCommit,
      filePath,
    )
    if (!snapshot) {
      return { reason: `retained-file proof failed: ${filePath}` }
    }
    snapshots.push(snapshot)
  }
  const presentPaths = new Set(
    snapshots
      .filter(snapshot => snapshot.present)
      .map(snapshot => snapshot.path),
  )
  if (
    presentPaths.size !== untracked.size ||
    [...untracked].some(filePath => !presentPaths.has(filePath))
  ) {
    return { reason: 'tracked dirt or unselected untracked content is present' }
  }
  return {
    proof: {
      candidateIdentity,
      head: commitState.head,
      paths: snapshots,
      retainedCommit: commitState.retainedCommit,
      retainedRef: config.retainedRef,
    },
  }
}

export function retainedFileProofsMatch(
  left: RetainedFileProof,
  right: RetainedFileProof,
): boolean {
  return (
    retainedFileIdentityMatches(
      left.candidateIdentity,
      right.candidateIdentity,
    ) &&
    left.head === right.head &&
    left.retainedCommit === right.retainedCommit &&
    left.retainedRef === right.retainedRef &&
    left.paths.length === right.paths.length &&
    left.paths.every((snapshot, index) => {
      const other = right.paths[index]
      return (
        other !== undefined &&
        snapshot.path === other.path &&
        snapshot.mode === other.mode &&
        snapshot.objectId === other.objectId &&
        snapshot.present === other.present &&
        (snapshot.identity === undefined
          ? other.identity === undefined
          : other.identity !== undefined &&
            retainedFileIdentityMatches(snapshot.identity, other.identity))
      )
    })
  )
}

export async function inspectRetainedFiles(
  config: RetainedFileConfig,
): Promise<RetainedFileInspection> {
  return inspectAll(config)
}
