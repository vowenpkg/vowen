import crypto from 'node:crypto'

import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  adminPushRecoveryKey,
  deleteAdminPushRecovery,
  readAdminPushRecovery,
  writeAdminPushRecovery,
} from '../../../../state/db.mts'
import {
  patchAdminPushProperties,
  readAdminPushRepository,
} from '../../push/github.mts'
import { readAdminPushRemoteSha } from '../../push/git.mts'
import {
  captureAdminMergeFollowupRoot,
  recordAdminMergeFollowup,
} from '../followup.mts'
import {
  recoverAdminProtectionRecord,
  restoreAdminProtections,
} from '../../push/transaction/protection.mts'
import {
  snapshotProtectionValues,
  adminProtectionChanges,
  sameProtectionValues,
} from '../../protection/model.mts'
import {
  mergePullRequest,
  readPullRequest,
  resolveAdminMergeDelivery,
} from '../github.mts'
import { isEligibleAdminMerge, sameMergeTuple } from '../model.mts'
import type { AdminMergeRecoveryRecord } from '../../../../state/db.mts'
import type { AdminPushRepository } from '../../push/github.mts'
import type { AdminPushDestination } from '../../push/git.mts'
import type { PullRequestState } from '../model.mts'

export interface AdminMergeTransactionInput {
  readonly baseBranch: string
  readonly beforeMerge: PullRequestState
  readonly destination: AdminPushDestination
  readonly expectedSource: string
  readonly needsReview: boolean
  readonly preMergeRunId: number
  readonly repoRoot: string
  readonly repository: AdminPushRepository
}

export interface AdminMergeTransactionOutcome {
  readonly __proto__?: null | undefined
  readonly baseBranch: string
  readonly error: string | undefined
  readonly headSha: string
  readonly mergeCommitSha: string | undefined
  readonly mergeConfirmed: boolean
  readonly postMergeCi: {
    readonly error: string | undefined
    readonly persisted: boolean
    readonly status: 'pending'
  }
  readonly preMergeRunId: number
  readonly pr: number
  readonly protectionsRestored: boolean
  readonly recoveryCleared: boolean
  readonly repository: string
}

interface AdminMergeAttempt {
  readonly activeRecord: AdminMergeRecoveryRecord
  readonly delivery: 'delivered' | 'not-delivered' | 'unknown'
  readonly mergeCommitSha: string | undefined
  readonly mergeError: unknown
}

interface AdminMergeProtectionRestore {
  readonly protectionsRestored: boolean
  readonly restoreError: string | undefined
}

interface AdminMergeFinalization {
  readonly followupError: string | undefined
  readonly followupPersisted: boolean
  readonly recoveryCleared: boolean
}

export function runAdminMergeTransaction(
  config: AdminMergeTransactionInput,
): AdminMergeTransactionOutcome {
  const { beforeMerge, destination } = config
  const repository = `${destination.owner}/${destination.repo}`
  const recoveryKey = adminPushRecoveryKey(destination)
  const followupRepoRoot = captureAdminMergeFollowupRoot(
    config.repoRoot,
    destination,
  )
  const changedProperties = adminProtectionChanges(
    config.repository.properties,
    { needsReview: config.needsReview },
  )
  const record: AdminMergeRecoveryRecord = {
    baseBranch: config.baseBranch,
    baseRepo: beforeMerge.baseRepo,
    baseSha: beforeMerge.baseSha,
    changedProperties,
    expectedHeadSha: config.expectedSource,
    host: destination.host,
    kind: 'merge',
    operationId: crypto.randomUUID(),
    operationStarted: false,
    originalProperties: snapshotProtectionValues(
      config.repository.properties,
      changedProperties,
    ),
    owner: destination.owner,
    phase: config.needsReview
      ? 'enabling-review-exemption'
      : changedProperties.length > 0
        ? 'enabling-audit-exemption'
        : 'merging',
    pr: beforeMerge.number,
    repo: destination.repo,
    version: 1,
    visibility: config.repository.visibility,
    followupRepoRoot,
  }
  writeAdminPushRecovery(record)

  let attempt: AdminMergeAttempt = {
    activeRecord: record,
    delivery: 'not-delivered',
    mergeCommitSha: undefined,
    mergeError: undefined,
  }
  let restoration: AdminMergeProtectionRestore
  try {
    attempt = runAdminMergeAttempt(config, record, repository)
  } finally {
    restoration = restoreAdminMergeProtections(
      destination,
      record,
      attempt.activeRecord,
    )
  }

  const finalization = finalizeAdminMergeRecovery(recoveryKey, attempt, {
    protectionsRestored: restoration.protectionsRestored,
  })

  return {
    __proto__: null,
    baseBranch: config.baseBranch,
    error: buildAdminMergeOutcomeError({
      delivery: attempt.delivery,
      followupError: finalization.followupError,
      mergeError: attempt.mergeError,
      recoveryCleared: finalization.recoveryCleared,
      restoreError: restoration.restoreError,
    }),
    headSha: config.expectedSource,
    mergeCommitSha: attempt.mergeCommitSha,
    mergeConfirmed: attempt.delivery === 'delivered',
    postMergeCi: {
      error: finalization.followupError,
      persisted: finalization.followupPersisted,
      status: 'pending',
    },
    preMergeRunId: config.preMergeRunId,
    pr: beforeMerge.number,
    protectionsRestored: restoration.protectionsRestored,
    recoveryCleared: finalization.recoveryCleared,
    repository,
  }
}

function runAdminMergeAttempt(
  config: AdminMergeTransactionInput,
  record: AdminMergeRecoveryRecord,
  repository: string,
): AdminMergeAttempt {
  let activeRecord = record
  let delivery: AdminMergeAttempt['delivery'] = 'not-delivered'
  let mergeCommitSha: string | undefined
  let mergeError: unknown
  try {
    if (record.changedProperties.length > 0) {
      const expected = Object.fromEntries(
        record.changedProperties.map(name => [name, 'true']),
      )
      patchAdminPushProperties(config.destination, expected)
      const patched = readAdminPushRepository(config.destination)
      if (
        !sameProtectionValues(
          patched.properties,
          expected,
          record.changedProperties,
        )
      ) {
        throw new Error('GitHub did not confirm the admin delivery exemptions.')
      }
    }
    const expectedPull = {
      baseBranch: config.baseBranch,
      baseRepo: repository,
      expectedSource: config.expectedSource,
      pr: config.beforeMerge.number,
    }
    const immediate = readPullRequest(
      config.destination,
      config.beforeMerge.number,
    )
    if (
      !isEligibleAdminMerge(immediate, expectedPull) ||
      !sameMergeTuple(config.beforeMerge, immediate)
    ) {
      throw new Error(
        'Pull request head or base changed immediately before merge.',
      )
    }
    activeRecord = { ...record, operationStarted: true, phase: 'merging' }
    writeAdminPushRecovery(activeRecord)
    try {
      mergePullRequest(
        config.destination,
        config.beforeMerge.number,
        config.expectedSource,
      )
    } catch (error) {
      mergeError = error
    }
    const receipt = resolveAdminMergeDelivery(config.destination, activeRecord)
    if (receipt.kind === 'delivered') {
      delivery = 'delivered'
      mergeCommitSha = receipt.mergeSha
      activeRecord = {
        ...activeRecord,
        confirmedMergeSha: mergeCommitSha,
        operationStarted: true,
        phase: 'restoring',
      }
      writeAdminPushRecovery(activeRecord)
    } else {
      delivery = 'unknown'
    }
  } catch (error) {
    mergeError = error
    if (activeRecord.operationStarted && delivery !== 'delivered') {
      delivery = 'unknown'
    }
  }
  return { activeRecord, delivery, mergeCommitSha, mergeError }
}

function restoreAdminMergeProtections(
  destination: AdminPushDestination,
  originalRecord: AdminMergeRecoveryRecord,
  activeRecord: AdminMergeRecoveryRecord,
): AdminMergeProtectionRestore {
  let protectionsRestored = originalRecord.changedProperties.length === 0
  let restoreError: string | undefined
  if (originalRecord.changedProperties.length > 0) {
    try {
      restoreAdminProtections({
        ports: {
          patchProperties(properties) {
            patchAdminPushProperties(destination, properties)
          },
          readRepository() {
            return readAdminPushRepository(destination)
          },
          saveRecovery: writeAdminPushRecovery,
        },
        record: activeRecord,
        repository: readAdminPushRepository(destination),
      })
      protectionsRestored = true
    } catch (error) {
      protectionsRestored = false
      restoreError = errorMessage(error)
      try {
        writeAdminPushRecovery({
          ...activeRecord,
          phase: 'restoration-pending',
        })
      } catch (journalError) {
        restoreError += `; recovery journal update failed: ${errorMessage(journalError)}`
      }
    }
  }
  return { protectionsRestored, restoreError }
}

function finalizeAdminMergeRecovery(
  recoveryKey: string,
  attempt: AdminMergeAttempt,
  options?: { readonly protectionsRestored?: boolean | undefined } | undefined,
): AdminMergeFinalization {
  const opts = { __proto__: null, ...options } as typeof options
  const protectionsRestored = opts?.protectionsRestored === true
  let followupPersisted = false
  let followupError: string | undefined
  let recoveryCleared = false
  if (attempt.delivery === 'delivered' && attempt.mergeCommitSha) {
    try {
      recordAdminMergeFollowup(attempt.activeRecord, attempt.mergeCommitSha, {
        protectionsRestored,
      })
      followupPersisted = true
    } catch (error) {
      followupError = errorMessage(error)
    }
  }
  if (attempt.delivery === 'unknown') {
    try {
      writeAdminPushRecovery({
        ...attempt.activeRecord,
        ...(attempt.mergeCommitSha
          ? { confirmedMergeSha: attempt.mergeCommitSha }
          : {}),
        operationStarted: true,
        phase: 'delivery-unknown',
      })
    } catch (error) {
      followupError = `Could not retain unknown delivery state: ${errorMessage(error)}`
    }
  } else if (
    followupPersisted &&
    attempt.mergeCommitSha &&
    protectionsRestored
  ) {
    try {
      deleteAdminPushRecovery(recoveryKey)
      recoveryCleared = true
    } catch (error) {
      followupError = `Merge and post-merge CI receipt are confirmed, but recovery state could not be cleared: ${errorMessage(error)}`
    }
  } else if (attempt.delivery === 'not-delivered' && protectionsRestored) {
    try {
      deleteAdminPushRecovery(recoveryKey)
      recoveryCleared = true
    } catch (error) {
      followupError = `No merge was delivered, but recovery state could not be cleared: ${errorMessage(error)}`
    }
  }
  return { followupError, followupPersisted, recoveryCleared }
}

function buildAdminMergeOutcomeError(config: {
  readonly delivery: AdminMergeAttempt['delivery']
  readonly followupError: string | undefined
  readonly mergeError: unknown
  readonly recoveryCleared: boolean
  readonly restoreError: string | undefined
}): string | undefined {
  const errors = [
    ...(config.delivery !== 'delivered' && config.mergeError !== undefined
      ? [errorMessage(config.mergeError)]
      : []),
    ...(config.restoreError ? [config.restoreError] : []),
    ...(config.followupError ? [config.followupError] : []),
    ...(config.delivery === 'unknown'
      ? [
          'Merge delivery is unknown. Inspect the saved PR receipt before any retry.',
        ]
      : config.delivery === 'not-delivered'
        ? [
            config.recoveryCleared
              ? 'The pull request was not merged. The recovery record was cleared after confirming no delivery.'
              : 'The pull request was not merged. Protection recovery remains pending.',
          ]
        : []),
  ]
  return errors.join('; ') || undefined
}

export function recoverAdminProtectionForDestination(config: {
  readonly destination: AdminPushDestination
  readonly repoRoot: string
  readonly repository?: AdminPushRepository | undefined
}): AdminPushRepository {
  const { destination, repoRoot } = config
  const key = adminPushRecoveryKey(destination)
  const record = readAdminPushRecovery(key)
  if (!record) {
    return config.repository ?? readAdminPushRepository(destination)
  }
  const repository = config.repository ?? readAdminPushRepository(destination)
  const recovered = recoverAdminProtectionRecord({
    key,
    ports: {
      deleteRecovery: deleteAdminPushRecovery,
      patchProperties(properties) {
        patchAdminPushProperties(destination, properties)
      },
      readRepository() {
        return readAdminPushRepository(destination)
      },
      saveRecovery: writeAdminPushRecovery,
      resolvePushDelivery(pushRecord) {
        if (!pushRecord.pushStarted) {
          return 'not-delivered'
        }
        const remoteSha = readAdminPushRemoteSha(
          destination,
          pushRecord.branch,
          repoRoot,
        )
        if (remoteSha === pushRecord.sourceSha) {
          return 'delivered'
        }
        return remoteSha === pushRecord.expectedRemoteSha
          ? 'not-delivered'
          : 'unknown'
      },
      resolveMergeDelivery(mergeRecord) {
        const receipt = resolveAdminMergeDelivery(destination, mergeRecord)
        return receipt.kind === 'delivered'
          ? { outcome: 'delivered', mergeSha: receipt.mergeSha }
          : receipt.kind === 'not-delivered'
            ? { outcome: 'not-delivered' }
            : { outcome: 'unknown' }
      },
      persistMergeFollowup(mergeRecord, mergeSha) {
        recordAdminMergeFollowup(mergeRecord, mergeSha, {
          protectionsRestored: true,
        })
      },
    },
    record,
    repository,
  })
  if (recovered.delivery === 'unknown') {
    throw new Error(
      `Previous admin ${record.kind === 'merge' ? 'merge' : 'push'} protections are restored, but delivery remains unknown. Where: ${record.owner}/${record.repo}. Fix: inspect the saved operation receipt before another protected write.`,
    )
  }
  return recovered.repository
}
