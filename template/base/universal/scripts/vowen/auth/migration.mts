import crypto from 'node:crypto'

import { assertCredentialProfileIdentityGroups } from './group.mts'
import { assertCredentialProfileOwner } from './identity.mts'
import {
  credentialBindingLockPath,
  credentialMigrationPath,
} from '../paths/auth.mts'
import { activateCredentialProfile, readCredentialProfile } from './profile.mts'
import { parseCredentialProfile } from './profile/schema.mts'
import {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadataUnlocked,
} from './profile/storage.mts'
import { credentialRequests } from './request.mts'

import type {
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialProfileActivation,
} from './types.mts'

export interface CredentialMigrationReceipt {
  readonly operationId: string
  readonly schemaVersion: 1
  readonly proposal: CredentialProfile
  readonly baseline: CredentialProfile
  readonly completed: readonly string[]
  readonly state: 'pending' | 'active'
}

export interface CredentialMigrationDependencies {
  readonly principal: () => CredentialLocalPrincipal
  readonly profile: () => Promise<CredentialProfile | undefined>
  readonly activate: (
    activation: CredentialProfileActivation,
  ) => Promise<CredentialProfile>
  readonly read: (filename: string) => Promise<unknown | undefined>
  readonly write: (
    filename: string,
    value: CredentialMigrationReceipt,
  ) => Promise<void>
  readonly lock: <T>(
    filename: string,
    operation: () => Promise<T>,
  ) => Promise<T>
  readonly verify: (environment: string, bindingId: string) => Promise<number>
  readonly import: (environment: string, bindingId: string) => Promise<number>
}

export function credentialMigrationId(profile: CredentialProfile): string {
  return crypto
    .createHash('sha256')
    .update(
      profile.bindings
        .map(record => record.bindingId)
        .toSorted()
        .join('\n'),
    )
    .digest('hex')
}

export function parseCredentialMigration(
  value: unknown,
): CredentialMigrationReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      'Invalid credential migration receipt. Fix: inspect the private migration metadata before retrying.',
    )
  }
  const record = value as Partial<
    Record<
      | 'operationId'
      | 'schemaVersion'
      | 'proposal'
      | 'baseline'
      | 'completed'
      | 'state',
      unknown
    >
  >
  const allowed = [
    'operationId',
    'schemaVersion',
    'proposal',
    'baseline',
    'completed',
    'state',
  ]
  if (
    Object.keys(record).some(key => !allowed.includes(key)) ||
    record.schemaVersion !== 1 ||
    typeof record.operationId !== 'string' ||
    !Array.isArray(record.completed) ||
    !record.completed.every(item => typeof item === 'string') ||
    (record.state !== 'active' && record.state !== 'pending')
  ) {
    throw new Error(
      'Invalid credential migration receipt. Fix: restore metadata written by credential setup.',
    )
  }
  const proposal = parseCredentialProfile(record.proposal)
  const baseline = parseCredentialProfile(record.baseline)
  const completed: string[] = record.completed
  assertCredentialMigrationProgress(
    proposal,
    record.operationId,
    completed,
    record.state,
  )
  return {
    operationId: record.operationId,
    schemaVersion: 1,
    proposal,
    baseline,
    completed,
    state: record.state,
  }
}

function assertCredentialMigrationProgress(
  proposal: CredentialProfile,
  operationId: string,
  completed: readonly string[],
  state: 'active' | 'pending',
): void {
  const ids = new Set(proposal.bindings.map(binding => binding.bindingId))
  if (
    !ids.size ||
    credentialMigrationId(proposal) !== operationId ||
    new Set(completed).size !== completed.length ||
    completed.some(id => !ids.has(id)) ||
    (state === 'active' && completed.length !== ids.size)
  ) {
    throw new Error(
      'Credential migration identity mismatch. Fix: restore the matching private receipt; do not combine operations.',
    )
  }
}

function mergeCredentialRecords(
  current: readonly CredentialBindingRecord[],
  additions: readonly CredentialBindingRecord[],
): CredentialBindingRecord[] {
  const records = new Map(current.map(record => [record.bindingId, record]))
  for (const record of additions) {
    const previous = records.get(record.bindingId)
    if (previous) {
      if (
        record.referenceRecordId &&
        record.referenceRecordId !== previous.referenceRecordId
      ) {
        throw new Error(
          'Credential source reference changed. Where: migration activation. Saw a different reference for an existing binding; wanted the recorded reference. Fix: review the selected source before migration.',
        )
      }
      continue
    }
    records.set(record.bindingId, record)
  }
  return [...records.values()]
}

function mergeCredentialActivation(
  proposal: CredentialProfile,
  baseline: CredentialProfile,
  current: CredentialProfile,
): { profile: CredentialProfile; changed: boolean } {
  const selections = new Map(
    current.selections.map(selection => [selection.definitionId, selection]),
  )
  let changed = false
  for (const selection of proposal.selections) {
    const previous = baseline.selections.find(
      entry => entry.definitionId === selection.definitionId,
    )
    const active = selections.get(selection.definitionId)
    if (
      active?.bindingId !== selection.bindingId &&
      active?.bindingId !== previous?.bindingId
    ) {
      throw new Error(
        'Credential selection changed during import. Where: profile activation. Saw a competing selection; wanted the original selection. Fix: review both selections in attended setup.',
      )
    }
    changed ||= active?.bindingId !== selection.bindingId
    selections.set(selection.definitionId, selection)
  }
  const merged = {
    ...current,
    bindings: mergeCredentialRecords(current.bindings, proposal.bindings),
    selections: [...selections.values()],
  }
  assertCredentialProfileIdentityGroups(merged)
  return { profile: merged, changed }
}

export async function migrateCredentialGroup(
  proposal: CredentialProfile,
  baseline: CredentialProfile,
  dependencies: CredentialMigrationDependencies,
): Promise<CredentialMigrationReceipt> {
  const principal = dependencies.principal()
  assertCredentialProfileOwner(proposal, principal)
  assertCredentialProfileOwner(baseline, principal)
  const definitions = proposal.bindings.map(
    record => record.binding.definitionId,
  )
  const requests = credentialRequests(definitions, proposal, principal)
  if (
    !requests.length ||
    requests.some(request => request.record.binding.storage !== 'sockeye')
  ) {
    throw new Error(
      'Credential migration has no protected import selection. Fix: select at least one Sockeye binding in attended setup.',
    )
  }
  const operationId = credentialMigrationId(proposal)
  const receiptPath = credentialMigrationPath(operationId)
  const ids = requests.map(request => request.record.bindingId).toSorted()
  async function locked(index: number): Promise<CredentialMigrationReceipt> {
    if (index < ids.length) {
      return await dependencies.lock(
        credentialBindingLockPath(ids[index]!),
        () => locked(index + 1),
      )
    }
    return await dependencies.lock(receiptPath, async () => {
      const saved = await dependencies.read(receiptPath)
      let receipt: CredentialMigrationReceipt =
        saved === undefined
          ? {
              operationId,
              schemaVersion: 1,
              proposal,
              baseline,
              completed: [],
              state: 'pending',
            }
          : parseCredentialMigration(saved)
      if (receipt.operationId !== operationId) {
        throw new Error(
          'Credential migration receipt does not match its path. Fix: restore the matching private receipt.',
        )
      }
      assertCredentialProfileOwner(receipt.proposal, principal)
      assertCredentialProfileOwner(receipt.baseline, principal)
      const before = (await dependencies.profile()) ?? baseline
      assertCredentialProfileOwner(before, principal)
      mergeCredentialActivation(receipt.proposal, receipt.baseline, before)
      await dependencies.write(receiptPath, receipt)
      for (const request of requests) {
        if (receipt.completed.includes(request.record.bindingId)) {
          const exitCode = await dependencies.verify(
            request.environment,
            request.record.bindingId,
          )
          if (exitCode !== 0) {
            throw new Error(
              `Stored credential verification failed. Where: ${request.record.binding.definitionId}. Saw exit ${exitCode}; wanted protected storage readback. Fix: repair the selected native binding before resuming operation ${operationId}.`,
            )
          }
        } else {
          const exitCode = await dependencies.import(
            request.environment,
            request.record.bindingId,
          )
          if (exitCode !== 0) {
            throw new Error(
              `Credential import stopped. Where: ${request.record.binding.definitionId}. Saw exit ${exitCode}; wanted verified native storage. Fix: resume operation ${operationId} through credentials:migrate.`,
            )
          }
          receipt = {
            ...receipt,
            completed: [...receipt.completed, request.record.bindingId],
          }
          await dependencies.write(receiptPath, receipt)
        }
      }
      const current = (await dependencies.profile()) ?? baseline
      assertCredentialProfileOwner(current, principal)
      const merged = mergeCredentialActivation(
        receipt.proposal,
        receipt.baseline,
        current,
      )
      if (merged.changed) {
        await dependencies.activate({
          expectedRevision: current.revision,
          localPrincipal: principal,
          bindings: merged.profile.bindings,
          selections: merged.profile.selections,
        })
      }
      receipt = { ...receipt, state: 'active' }
      await dependencies.write(receiptPath, receipt)
      return receipt
    })
  }
  return await locked(0)
}

export function credentialMigrationDependencies(
  principal: () => CredentialLocalPrincipal,
  importer: CredentialMigrationDependencies['import'],
  verifier: CredentialMigrationDependencies['verify'],
): CredentialMigrationDependencies {
  return {
    activate: activateCredentialProfile,
    import: importer,
    lock: withCredentialMetadataLock,
    principal,
    profile: readCredentialProfile,
    read: readCredentialMetadata,
    write: writeCredentialMetadataUnlocked,
    verify: verifier,
  }
}
