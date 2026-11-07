import crypto from 'node:crypto'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { credentialKeychainAttentionPath } from '../paths/auth.mts'
import {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadata,
  writeCredentialMetadataUnlocked,
} from './profile/storage.mts'

export type CredentialKeychainAttentionReason =
  | 'cancelled'
  | 'timed-out'
  | 'uncertain-failure'

export interface CredentialKeychainAttentionRecord {
  readonly schemaVersion: 1
  readonly attemptId: string
  readonly bindingId: string
  readonly reason: CredentialKeychainAttentionReason
  readonly recordedAt: number
}

export type CredentialKeychainOperationResult<Value> =
  | { readonly outcome: 'ready'; readonly value: Value }
  | { readonly outcome: 'missing' }
  | {
      readonly outcome: 'attention-required'
      readonly reason: CredentialKeychainAttentionReason
    }

export type CredentialKeychainAccessResult<Value> =
  | { readonly outcome: 'ready'; readonly value: Value }
  | { readonly outcome: 'missing' }
  | ({ readonly outcome: 'attention-required' } & Omit<
      CredentialKeychainAttentionRecord,
      'attemptId' | 'schemaVersion'
    >)

export interface CredentialKeychainAttentionStorage {
  read(): Promise<unknown | undefined>
  write(value: CredentialKeychainAttentionRecord | null): Promise<void>
  clearIfCurrent(attemptId: string): Promise<boolean>
}

export interface CredentialKeychainAccessConfig<Value> {
  readonly bindingId: string
  readonly mode: 'background' | 'attended-retry'
  readonly operation: (
    mode: CredentialKeychainAccessConfig<Value>['mode'],
  ) => Promise<CredentialKeychainOperationResult<Value>>
  readonly storage?: CredentialKeychainAttentionStorage | undefined
  readonly clock?: (() => number) | undefined
}

const ATTENTION_REASONS: readonly CredentialKeychainAttentionReason[] = [
  'cancelled',
  'timed-out',
  'uncertain-failure',
]

function isAttentionReason(
  value: unknown,
): value is CredentialKeychainAttentionReason {
  return ATTENTION_REASONS.some(reason => reason === value)
}

function readAttentionRecord(
  value: unknown,
): CredentialKeychainAttentionRecord | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  if (
    !isPlainObject(value) ||
    Object.keys(value).length !== 5 ||
    value['schemaVersion'] !== 1 ||
    typeof value['attemptId'] !== 'string' ||
    !/^[a-f0-9]{32}$/u.test(value['attemptId']) ||
    typeof value['bindingId'] !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value['bindingId']) ||
    !isAttentionReason(value['reason']) ||
    typeof value['recordedAt'] !== 'number' ||
    !Number.isSafeInteger(value['recordedAt']) ||
    value['recordedAt'] < 0
  ) {
    throw new Error(
      'Credential Keychain attention state is invalid. Where: private credential metadata. Saw an unsupported record; wanted an attempt ID, binding ID, attention reason, and timestamp only. Fix: restore the attention state through an attended retry.',
    )
  }
  return {
    schemaVersion: 1,
    attemptId: value['attemptId'],
    bindingId: value['bindingId'],
    reason: value['reason'],
    recordedAt: value['recordedAt'],
  }
}

function publicAttentionResult(
  record: CredentialKeychainAttentionRecord,
): CredentialKeychainAccessResult<never> {
  return {
    outcome: 'attention-required',
    bindingId: record.bindingId,
    reason: record.reason,
    recordedAt: record.recordedAt,
  }
}

function assertCredentialBindingId(bindingId: string): void {
  if (!/^[a-f0-9]{64}$/u.test(bindingId)) {
    throw new Error(
      'Credential Keychain binding ID is invalid. Where: managed Keychain access. Saw an invalid binding identifier; wanted a 64-character lowercase hexadecimal binding ID. Fix: use the resolved credential binding ID.',
    )
  }
}

export async function runCredentialKeychainAccess<Value>(
  config: CredentialKeychainAccessConfig<Value>,
): Promise<CredentialKeychainAccessResult<Value>> {
  assertCredentialBindingId(config.bindingId)
  const storage = config.storage ?? defaultCredentialKeychainAttentionStorage()
  const clock = config.clock ?? Date.now
  if (config.mode === 'background') {
    const existing = readAttentionRecord(await storage.read())
    if (existing) {
      return publicAttentionResult(existing)
    }
  }
  let attempt: CredentialKeychainAttentionRecord | undefined
  if (config.mode === 'attended-retry') {
    attempt = createAttentionRecord(
      config.bindingId,
      'uncertain-failure',
      clock,
    )
    await storage.write(attempt)
  }
  let outcome: CredentialKeychainOperationResult<Value>
  try {
    outcome = await config.operation(config.mode)
  } catch (error) {
    await storage.write(
      createAttentionRecord(config.bindingId, 'uncertain-failure', clock),
    )
    throw error
  }
  if (outcome.outcome === 'attention-required') {
    const record = createAttentionRecord(
      config.bindingId,
      outcome.reason,
      clock,
    )
    await storage.write(record)
    return publicAttentionResult(record)
  }
  if (
    config.mode === 'attended-retry' &&
    outcome.outcome === 'ready' &&
    attempt
  ) {
    await storage.clearIfCurrent(attempt.attemptId)
  }
  return outcome
}

function createAttentionRecord(
  bindingId: string,
  reason: CredentialKeychainAttentionReason,
  clock: () => number,
): CredentialKeychainAttentionRecord {
  const recordedAt = clock()
  if (!Number.isSafeInteger(recordedAt) || recordedAt < 0) {
    throw new Error(
      'Credential Keychain attention time is invalid. Where: private credential metadata. Saw an unsafe timestamp; wanted a non-negative integer. Fix: use a monotonic wall-clock source.',
    )
  }
  return {
    schemaVersion: 1,
    attemptId: crypto.randomBytes(16).toString('hex'),
    bindingId,
    reason,
    recordedAt,
  }
}

function defaultCredentialKeychainAttentionStorage(): CredentialKeychainAttentionStorage {
  const filename = credentialKeychainAttentionPath()
  return {
    read() {
      return readCredentialMetadata(filename)
    },
    write(value) {
      return writeCredentialMetadata(filename, value)
    },
    async clearIfCurrent(attemptId) {
      return await withCredentialMetadataLock(filename, async () => {
        const current = readAttentionRecord(
          await readCredentialMetadata(filename),
        )
        if (current?.attemptId !== attemptId) {
          return false
        }
        // oxlint-disable-next-line keel/prefer-undefined-over-null -- JSON null clears the persisted attention marker.
        await writeCredentialMetadataUnlocked(filename, null)
        return true
      })
    },
  }
}
