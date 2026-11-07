import fs from 'node:fs/promises'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  fileMatchesBlob,
  hasNoFilterAttribute,
  inspectAll,
  parseUntrackedStatus,
  readCommit,
  retainedFileProofsMatch,
  stateStillSafeBeforeUnlink,
  untrackedMatchesExpected,
} from '../retained-files.mts'
import {
  readRetainedDirectoryIdentity,
  retainedDirectoryIdentityMatches,
  retainedFileIdentityMatches,
  verifyRetainedPathComponents,
} from './path.mts'

import type {
  RetainedFileConfig,
  RetainedFileProof,
  RetainedFileReconciliation,
} from '../retained-files.mts'
import type { RetainedFileSnapshot } from '../retained-files.mts'

async function reconcileOneRetainedFile(
  config: RetainedFileConfig,
  proof: RetainedFileProof,
  snapshot: RetainedFileSnapshot,
  expectedPresent: ReadonlySet<string>,
): Promise<string | undefined> {
  if (!(await retainedStatusMatchesProof(config, proof, expectedPresent))) {
    return 'worktree or retained branch changed before deletion'
  }
  if (!(await retainedFileMatchesProof(config, snapshot))) {
    return `retained-file changed before deletion: ${snapshot.path}`
  }
  if (!(await stateStillSafeBeforeUnlink(config, proof, expectedPresent))) {
    return 'worktree or retained branch changed before deletion'
  }
  if (!(await retainedPathIdentityMatches(config, proof, snapshot))) {
    return `retained-file changed before deletion: ${snapshot.path}`
  }
  return unlinkRetainedFile(config, snapshot)
}

async function retainedStatusMatchesProof(
  config: RetainedFileConfig,
  proof: RetainedFileProof,
  expectedPresent: ReadonlySet<string>,
): Promise<boolean> {
  const results = await Promise.all([
    readCommit(config),
    readRetainedDirectoryIdentity(config.candidatePath),
    config.run(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      config.candidatePath,
    ),
  ])
  const { 0: commitState, 1: candidateIdentity, 2: status } = results
  const currentUntracked =
    status.code === 0 ? parseUntrackedStatus(status.stdout) : undefined
  return (
    commitState?.head === proof.head &&
    commitState.retainedCommit === proof.retainedCommit &&
    candidateIdentity !== undefined &&
    retainedDirectoryIdentityMatches(
      proof.candidateIdentity,
      candidateIdentity,
    ) &&
    currentUntracked !== undefined &&
    untrackedMatchesExpected(currentUntracked, expectedPresent)
  )
}

async function retainedFileMatchesProof(
  config: RetainedFileConfig,
  snapshot: RetainedFileSnapshot,
): Promise<boolean> {
  const identity = await verifyRetainedPathComponents(
    config.candidatePath,
    snapshot.path,
  )
  return (
    identity !== undefined &&
    identity !== 'missing' &&
    snapshot.identity !== undefined &&
    retainedFileIdentityMatches(snapshot.identity, identity) &&
    ((identity.mode & 0o111) === 0) === (snapshot.mode === '100644') &&
    (await fileMatchesBlob(config, snapshot.path, snapshot.objectId)) &&
    (await hasNoFilterAttribute(config, snapshot.path))
  )
}

async function retainedPathIdentityMatches(
  config: RetainedFileConfig,
  proof: RetainedFileProof,
  snapshot: RetainedFileSnapshot,
): Promise<boolean> {
  const candidateIdentity = await readRetainedDirectoryIdentity(
    config.candidatePath,
  )
  const identity = await verifyRetainedPathComponents(
    config.candidatePath,
    snapshot.path,
  )
  return (
    candidateIdentity !== undefined &&
    retainedDirectoryIdentityMatches(
      proof.candidateIdentity,
      candidateIdentity,
    ) &&
    identity !== undefined &&
    identity !== 'missing' &&
    snapshot.identity !== undefined &&
    retainedFileIdentityMatches(snapshot.identity, identity)
  )
}

async function unlinkRetainedFile(
  config: RetainedFileConfig,
  snapshot: RetainedFileSnapshot,
): Promise<string | undefined> {
  const normalizedPath = normalizePath(snapshot.path)
  // This deletes one proven regular file. Recursive or glob deletion can cross the checked target if it changes type.
  try {
    // oxlint-disable-next-line keel/prefer-safe-delete -- exact file only.
    await fs.unlink(
      path.join(config.candidatePath, ...normalizedPath.split('/')),
    )
  } catch {
    return `could not remove retained file: ${snapshot.path}`
  }
  return undefined
}

export async function reconcileRetainedFiles(
  config: RetainedFileConfig,
  expectedProof: RetainedFileProof,
): Promise<RetainedFileReconciliation> {
  const current = await inspectAll(config)
  if (
    !current.proof ||
    !retainedFileProofsMatch(expectedProof, current.proof)
  ) {
    return {
      removedPaths: [],
      reason: current.reason ?? 'retained-file proof changed before deletion',
    }
  }
  const removedPaths: string[] = []
  for (const snapshot of current.proof.paths) {
    if (!snapshot.present) {
      continue
    }
    if (Date.now() >= config.deadline) {
      return { removedPaths, reason: 'worktree sweep budget exhausted' }
    }
    const expectedPresent = new Set(
      current.proof.paths
        .filter(entry => entry.present && !removedPaths.includes(entry.path))
        .map(entry => entry.path),
    )
    const reason = await reconcileOneRetainedFile(
      config,
      current.proof,
      snapshot,
      expectedPresent,
    )
    if (reason) {
      return { removedPaths, reason }
    }
    removedPaths.push(snapshot.path)
  }
  return { removedPaths }
}
