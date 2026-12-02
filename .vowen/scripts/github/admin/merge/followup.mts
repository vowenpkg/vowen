import { realpathSync, statSync } from 'node:fs'
import path from 'node:path'

import { safeProcessEnv } from '../../../process/safe-env.mts'

import {
  recordDeliveredPush,
  recordPendingPush,
} from '../../../../../packages/ai/catalog/hooks/vowen/_shared/push/green.mts'
import { gitSync } from '../../../git/exec.mts'
import type { AdminMergeRecoveryRecord } from '../../../state/db.mts'
import type { AdminPushDestination } from '../push/git.mts'
import { readAdminPushDestination } from '../push/git.mts'

export function captureAdminMergeFollowupRoot(
  repoRoot: string,
  destination: AdminPushDestination,
): string {
  const followupRepoRoot = path.resolve(repoRoot)
  validateAdminMergeFollowupRoot(followupRepoRoot, destination)
  return followupRepoRoot
}

export function recordAdminMergeFollowup(
  record: AdminMergeRecoveryRecord,
  mergeSha: string,
  options?: { readonly protectionsRestored?: boolean | undefined } | undefined,
): void {
  const opts = { __proto__: null, ...options } as typeof options
  if (!record.followupRepoRoot) {
    throw new Error(
      `Confirmed admin merge ${record.owner}/${record.repo}#${record.pr} lacks its original post-merge CI checkout. Fix: restore the original checkout and reconcile its pending CI receipt before retrying recovery.`,
    )
  }
  // Git object IDs are SHA-1 (40 hex chars) or SHA-256 (64 hex chars).
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(mergeSha)) {
    throw new Error(
      `Confirmed admin merge has an invalid squash SHA. Where: ${record.owner}/${record.repo}#${record.pr}. Saw: ${mergeSha}. Fix: inspect the saved PR receipt before retrying recovery.`,
    )
  }
  if (
    record.confirmedMergeSha !== undefined &&
    mergeSha.toLowerCase() !== record.confirmedMergeSha.toLowerCase()
  ) {
    throw new Error(
      `Confirmed admin merge SHA changed during recovery. Where: ${record.owner}/${record.repo}#${record.pr}. Saw: ${mergeSha}; wanted ${record.confirmedMergeSha}. Fix: inspect the saved PR receipt before retrying recovery.`,
    )
  }
  const destination = {
    host: record.host,
    owner: record.owner,
    repo: record.repo,
  }
  validateAdminMergeFollowupRoot(record.followupRepoRoot, destination)
  if (opts?.protectionsRestored === true) {
    recordDeliveredPush(record.followupRepoRoot, mergeSha, record.baseBranch)
  } else {
    recordPendingPush(record.followupRepoRoot, mergeSha, record.baseBranch, {
      delivery: 'delivered',
      protectionsRestored: false,
    })
  }
}

function validateAdminMergeFollowupRoot(
  repoRoot: string,
  destination: Pick<AdminPushDestination, 'host' | 'owner' | 'repo'>,
): void {
  if (
    repoRoot.length === 0 ||
    /[\u0000-\u001f\u007f]/u.test(repoRoot) ||
    !path.isAbsolute(repoRoot) ||
    path.resolve(repoRoot) !== repoRoot
  ) {
    throw new Error(
      `Admin merge follow-up checkout path is invalid. Saw: ${repoRoot}. Fix: use the canonical absolute path of the originating Git checkout.`,
    )
  }
  const realCheckout = realpathSync(repoRoot)
  if (!statSync(realCheckout).isDirectory()) {
    throw new Error(
      `Admin merge follow-up checkout is not a directory. Where: ${repoRoot}. Fix: restore the originating Git checkout before recovering its pending CI receipt.`,
    )
  }
  const gitTop = gitSync(['rev-parse', '--show-toplevel'], {
    cwd: repoRoot,
    env: safeProcessEnv(),
    timeout: 5000,
  })
  const gitTopPath = String(gitTop.stdout ?? '').trim()
  if (
    gitTop.status !== 0 ||
    !gitTopPath ||
    realpathSync(gitTopPath) !== realCheckout
  ) {
    throw new Error(
      `Admin merge follow-up path is not a Git checkout root. Where: ${repoRoot}. Saw: ${gitTopPath || String(gitTop.stderr ?? '').trim()}. Fix: restore the originating checkout at its saved root.`,
    )
  }
  const savedDestination = readAdminPushDestination(repoRoot)
  if (
    savedDestination.host.toLowerCase() !== destination.host.toLowerCase() ||
    savedDestination.owner.toLowerCase() !== destination.owner.toLowerCase() ||
    savedDestination.repo.toLowerCase() !== destination.repo.toLowerCase()
  ) {
    throw new Error(
      `Admin merge follow-up checkout origin does not match the recovery destination. Where: ${repoRoot}. Saw: ${savedDestination.owner}/${savedDestination.repo}; wanted ${destination.owner}/${destination.repo}. Fix: restore origin's push destination before recovery.`,
    )
  }
}
