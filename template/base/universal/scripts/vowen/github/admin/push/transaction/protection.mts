import type {
  AdminMergeRecoveryRecord,
  AdminPushRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
  LegacyAdminPushRecoveryRecord,
} from '../../../../state/db.mts'
import type { AdminPushRepository } from '../github.mts'
import {
  buildProtectionRestorationPlan,
  protectionRestorationConflictMessage,
  sameProtectionValues,
} from '../../protection/model.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'

export interface AdminProtectionMutationPorts {
  patchProperties(properties: Readonly<Record<string, string | null>>): void
  readRepository(): AdminPushRepository
  saveRecovery(record: AdminPushRecoveryRecord): void
}

export interface AdminProtectionRecoveryPorts extends AdminProtectionMutationPorts {
  deleteRecovery(key: string): void
  resolveMergeDelivery(
    record: AdminMergeRecoveryRecord,
  ):
    | { outcome: 'delivered'; mergeSha: string }
    | { outcome: 'not-delivered' | 'unknown' }
  resolvePushDelivery(
    record: LegacyAdminPushRecoveryRecord | ExplicitAdminPushRecoveryRecord,
  ): 'delivered' | 'not-delivered' | 'unknown'
  persistMergeFollowup(record: AdminMergeRecoveryRecord, mergeSha: string): void
}

export interface AdminProtectionRecoveryOutcome {
  readonly delivery: 'delivered' | 'not-delivered' | 'unknown'
  readonly mergeSha?: string | undefined
  readonly repository: AdminPushRepository
}

export function restoreAdminProtections(config: {
  ports: AdminProtectionMutationPorts
  record: AdminPushRecoveryRecord
  repository: AdminPushRepository
}): AdminPushRepository {
  let repository = config.repository
  const names = config.record.changedProperties
  if (names.length === 0) {
    return repository
  }
  const plan = buildProtectionRestorationPlan(
    repository.properties,
    config.record,
  )
  if (plan.conflicts.length > 0) {
    config.ports.saveRecovery({
      ...config.record,
      phase: 'restoration-pending',
    })
    throw new Error(protectionRestorationConflictMessage(plan.conflicts))
  }
  if (Object.keys(plan.patch).length > 0) {
    let phaseError: unknown
    try {
      config.ports.saveRecovery({ ...config.record, phase: 'restoring' })
    } catch (error) {
      phaseError = error
    }
    try {
      config.ports.patchProperties(plan.patch)
      repository = config.ports.readRepository()
    } catch (error) {
      try {
        config.ports.saveRecovery({
          ...config.record,
          phase: 'restoration-pending',
        })
      } catch (journalError) {
        throw new Error(
          `Protection restore failed (${errorMessage(error)}); recovery state update failed (${errorMessage(journalError)})${phaseError === undefined ? '' : `; restoring phase update also failed (${errorMessage(phaseError)})`}.`,
        )
      }
      if (phaseError !== undefined) {
        throw new Error(
          `Protection restore failed (${errorMessage(error)}); restoring phase update failed (${errorMessage(phaseError)}).`,
        )
      }
      throw error
    }
  }
  if (
    !sameProtectionValues(
      repository.properties,
      config.record.originalProperties,
      names,
    )
  ) {
    config.ports.saveRecovery({
      ...config.record,
      phase: 'restoration-pending',
    })
    const conflict = buildProtectionRestorationPlan(
      repository.properties,
      config.record,
    )
    throw new Error(
      conflict.conflicts.length > 0
        ? protectionRestorationConflictMessage(conflict.conflicts)
        : 'Protection restoration did not read back the saved values. The recovery record remains pending.',
    )
  }
  return repository
}

export function recoverAdminProtectionRecord(config: {
  key: string
  ports: AdminProtectionRecoveryPorts
  record: AdminPushRecoveryRecord
  repository: AdminPushRepository
}): AdminProtectionRecoveryOutcome {
  const repository = restoreAdminProtections(config)
  if (config.record.kind !== 'merge') {
    const delivery = config.ports.resolvePushDelivery(config.record)
    if (delivery === 'unknown') {
      config.ports.saveRecovery({ ...config.record, phase: 'delivery-unknown' })
      return { delivery, repository }
    }
    config.ports.deleteRecovery(config.key)
    return { delivery, repository }
  }
  const receipt = config.record.operationStarted
    ? config.ports.resolveMergeDelivery(config.record)
    : { outcome: 'not-delivered' as const }
  if (receipt.outcome === 'unknown') {
    config.ports.saveRecovery({ ...config.record, phase: 'delivery-unknown' })
    return { delivery: 'unknown', repository }
  }
  if (receipt.outcome === 'delivered') {
    const saved = {
      ...config.record,
      confirmedMergeSha: receipt.mergeSha,
      phase: 'delivery-unknown' as const,
    }
    config.ports.saveRecovery(saved)
    config.ports.persistMergeFollowup(saved, receipt.mergeSha)
    config.ports.deleteRecovery(config.key)
    return {
      delivery: 'delivered',
      mergeSha: receipt.mergeSha,
      repository,
    }
  }
  config.ports.deleteRecovery(config.key)
  return { delivery: 'not-delivered', repository }
}
