import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { CredentialOperationError } from '../operation-error.mts'
import { withOnePasswordRead } from '../one-password/request.mts'
import {
  credentialOtpBindingsPath,
  credentialProfileDirectory,
} from '../../paths/auth.mts'
import {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadataUnlocked,
} from '../profile/storage.mts'

export interface CredentialOtpBinding {
  readonly provider: string
  readonly realm: string
  readonly subject: string
  readonly accountId: string
  readonly vaultId: string
  readonly itemId: string
  readonly fieldId: string
}

interface CredentialOtpBindingStore {
  readonly schemaVersion: 1
  readonly bindings: readonly CredentialOtpBinding[]
}

function validSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  )
}

function parseBinding(value: unknown): CredentialOtpBinding {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('1Password OTP binding metadata is invalid.')
  }
  const binding = value as Record<string, unknown>
  const keys = Object.keys(binding).toSorted()
  if (
    keys.join(',') !==
      'accountId,fieldId,itemId,provider,realm,subject,vaultId' ||
    !validSegment(binding['provider']) ||
    !validSegment(binding['realm']) ||
    !validSegment(binding['subject']) ||
    !validSegment(binding['accountId']) ||
    !validSegment(binding['vaultId']) ||
    !validSegment(binding['itemId']) ||
    !validSegment(binding['fieldId'])
  ) {
    throw new Error('1Password OTP binding metadata is invalid.')
  }
  return {
    provider: binding['provider'],
    realm: binding['realm'],
    subject: binding['subject'],
    accountId: binding['accountId'],
    vaultId: binding['vaultId'],
    itemId: binding['itemId'],
    fieldId: binding['fieldId'],
  }
}

function parseStore(value: unknown): CredentialOtpBindingStore {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).toSorted().join(',') !== 'bindings,schemaVersion'
  ) {
    throw new Error('1Password OTP binding store is invalid.')
  }
  const store = value as Record<string, unknown>
  if (store['schemaVersion'] !== 1 || !Array.isArray(store['bindings'])) {
    throw new Error('1Password OTP binding store is invalid.')
  }
  const bindings = store['bindings'].map(parseBinding)
  const keys = new Set<string>()
  for (let index = 0, { length } = bindings; index < length; index += 1) {
    const binding = bindings[index]!
    const key = `${binding.provider}\u0000${binding.realm}\u0000${binding.subject}`
    if (keys.has(key)) {
      throw new Error('1Password OTP binding store contains duplicates.')
    }
    keys.add(key)
  }
  return { schemaVersion: 1, bindings }
}

export async function readCredentialOtpBinding(
  identity: Pick<CredentialOtpBinding, 'provider' | 'realm' | 'subject'>,
): Promise<CredentialOtpBinding | undefined> {
  const value = await readCredentialMetadata(credentialOtpBindingsPath(), {
    stateRoot: credentialProfileDirectory(),
  })
  if (value === undefined) {
    return undefined
  }
  const store = parseStore(value)
  return store.bindings.find(
    binding =>
      binding.provider === identity.provider &&
      binding.realm === identity.realm &&
      binding.subject === identity.subject,
  )
}

export async function writeCredentialOtpBinding(
  value: CredentialOtpBinding,
): Promise<void> {
  const binding = parseBinding(value)
  const filename = credentialOtpBindingsPath()
  const stateRoot = credentialProfileDirectory()
  await withCredentialMetadataLock(
    filename,
    async () => {
      const currentValue = await readCredentialMetadata(filename, { stateRoot })
      const current =
        currentValue === undefined
          ? { schemaVersion: 1 as const, bindings: [] }
          : parseStore(currentValue)
      const bindings = current.bindings.filter(
        candidate =>
          candidate.provider !== binding.provider ||
          candidate.realm !== binding.realm ||
          candidate.subject !== binding.subject,
      )
      bindings.push(binding)
      await writeCredentialMetadataUnlocked(
        filename,
        { schemaVersion: 1, bindings },
        { stateRoot },
      )
    },
    { stateRoot },
  )
}

export async function readCredentialOtpCode(
  binding: CredentialOtpBinding,
): Promise<string | undefined> {
  try {
    const args = [
      'item',
      'get',
      binding.itemId,
      '--vault',
      binding.vaultId,
      '--account',
      binding.accountId,
      '--otp',
    ]
    return await withOnePasswordRead(binding.accountId, args, () => {
      try {
        const result = spawnSync('op', args, {
          encoding: 'utf8',
          stdio: 'pipe',
          stdioString: true,
          timeout: 5000,
        })
        if (
          result.error !== undefined &&
          errorCode(result.error) === 'ETIMEDOUT'
        ) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        if (result.status !== 0) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        const output =
          typeof result.stdout === 'string' ? result.stdout.trim() : ''
        return /^\d{6}$/u.test(output) ? output : undefined
      } catch (error) {
        if (error instanceof CredentialOperationError) {
          throw error
        }
        if (errorCode(error) === 'ETIMEDOUT') {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        throw new CredentialOperationError('source-command-failed')
      }
    })
  } catch (error) {
    if (error instanceof CredentialOperationError) {
      throw error
    }
    if (errorCode(error) === 'ETIMEDOUT') {
      throw new CredentialOperationError('one-password-auth-pending')
    }
    throw new CredentialOperationError('source-command-failed')
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}
