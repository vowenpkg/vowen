import crypto from 'node:crypto'
import process from 'node:process'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import {
  clearCache,
  deleteSecret as deleteStoredSecret,
  readSecret as readStoredSecret,
  writeSecret as writeStoredSecret,
} from '@fleet/lib-stable/secrets/keychain'
import { runAsync } from '@fleet/lib-stable/secrets/macos'
import {
  withCredentialKeychainPrompt,
  withCredentialKeychainRead,
} from '../keychain-prompt.mts'
import type { CredentialAddress } from '../types.mts'
import { writeMacOSKeychainCredential } from './write.mts'

export { clearCache }

export class CredentialKeychainReadError extends Error {
  readonly code = 'ERR_CREDENTIAL_KEYCHAIN_ATTENTION'
  readonly reason: 'cancelled' | 'uncertain-failure'
  readonly status: number | null

  constructor(
    reason: 'cancelled' | 'uncertain-failure',
    status: number | null,
  ) {
    super(
      reason === 'cancelled'
        ? 'Keychain credential read was cancelled. Check credential access before retrying.'
        : `Keychain credential access failed. Native exit status: ${status ?? 'unknown'}. Check credential access before retrying.`,
    )
    this.reason = reason
    this.status = status
  }
}

export function credentialKeychainReadKey(address: CredentialAddress): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(['keychain-read', address.service, address.account]))
    .digest('hex')
}

export function interpretCredentialKeychainRead(result: {
  status: number | null
  stdout: string
}): string | undefined {
  if (result.status === 0) {
    return result.stdout.trim() || undefined
  }
  if (result.status === 44) {
    return undefined
  }
  throw new CredentialKeychainReadError(
    result.status === 128 ? 'cancelled' : 'uncertain-failure',
    result.status,
  )
}

export async function readSecret(
  address: CredentialAddress,
): Promise<string | undefined> {
  if (getEnvValue('VITEST') || getEnvValue('VITEST_WORKER_ID')) {
    return undefined
  }
  return await withCredentialKeychainRead(
    credentialKeychainReadKey(address),
    async () => {
      if (process.platform === 'darwin') {
        return interpretCredentialKeychainRead(
          await runAsync([
            'find-generic-password',
            '-s',
            address.service,
            '-a',
            address.account,
            '-w',
          ]),
        )
      }
      return await readStoredSecret(address)
    },
  )
}

export async function writeSecret(
  entry: Parameters<typeof writeStoredSecret>[0],
): Promise<void> {
  assertCredentialKeychainMutationAllowed()
  await withCredentialKeychainPrompt(async () => {
    if (process.platform === 'darwin') {
      await writeMacOSKeychainCredential(entry, { allowAllApplications: true })
    } else {
      await writeStoredSecret(entry)
    }
    clearCache()
  })
}

export async function deleteSecret(
  address: CredentialAddress,
): Promise<'removed' | 'absent'> {
  assertCredentialKeychainMutationAllowed()
  return await withCredentialKeychainPrompt(async () => {
    const result =
      process.platform === 'darwin'
        ? interpretCredentialKeychainDelete(
            await runAsync([
              'delete-generic-password',
              '-s',
              address.service,
              '-a',
              address.account,
            ]),
          )
        : await deleteStoredSecret(address)
    clearCache()
    return result
  })
}

export function interpretCredentialKeychainDelete(result: {
  status: number | null
}): 'removed' | 'absent' {
  if (result.status === 0) {
    return 'removed'
  }
  if (result.status === 44) {
    return 'absent'
  }
  throw new CredentialKeychainReadError(
    result.status === 128 ? 'cancelled' : 'uncertain-failure',
    result.status,
  )
}

function assertCredentialKeychainMutationAllowed(): void {
  if (getEnvValue('VITEST') || getEnvValue('VITEST_WORKER_ID')) {
    throw new Error(
      'Tests must inject credential storage instead of changing the OS Keychain.',
    )
  }
}
