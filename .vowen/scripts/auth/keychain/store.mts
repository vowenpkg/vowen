import crypto from 'node:crypto'
import process from 'node:process'

import { spawn } from '../../process/child-process.mts'
import {
  deleteWindowsSecret,
  readWindowsSecret,
  writeWindowsSecret,
} from './windows.mts'
import {
  deleteLinuxSecret,
  readLinuxSecret,
  writeLinuxSecret,
} from './linux.mts'
import {
  withCredentialKeychainPrompt,
  withCredentialKeychainRead,
} from '../keychain-prompt.mts'
import type { CredentialAddress } from '../types.mts'
import { writeMacOSKeychainCredential } from './write.mts'

const cache = new Map<string, string | undefined>()
const pendingReads = new Map<string, Promise<string | undefined>>()

export function clearCache(): void {
  cache.clear()
}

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
  if (process.env['VITEST'] || process.env['VITEST_WORKER_ID']) {
    return undefined
  }
  const key = credentialKeychainReadKey(address)
  if (cache.has(key)) {
    return cache.get(key)
  }
  const pending = pendingReads.get(key)
  if (pending) {
    return await pending
  }
  const read = withCredentialKeychainRead(key, async () => {
    if (process.platform === 'darwin') {
      return interpretCredentialKeychainRead(
        await runSecurity([
          'find-generic-password',
          '-s',
          address.service,
          '-a',
          address.account,
          '-w',
        ]),
      )
    }
    if (process.platform === 'win32') {
      return await readWindowsSecret(address.service, address.account)
    }
    if (process.platform === 'linux') {
      return await readLinuxSecret(address.service, address.account)
    }
    return undefined
  })
  pendingReads.set(key, read)
  try {
    const value = await read
    cache.set(key, value)
    return value
  } finally {
    pendingReads.delete(key)
  }
}

export async function writeSecret(
  entry: CredentialAddress & { value: string },
): Promise<void> {
  assertCredentialKeychainMutationAllowed()
  await withCredentialKeychainPrompt(async () => {
    if (process.platform === 'darwin') {
      await writeMacOSKeychainCredential(entry, { allowAllApplications: true })
    } else if (process.platform === 'win32') {
      await writeWindowsSecret(entry.service, entry.account, entry.value)
    } else if (process.platform === 'linux') {
      await writeLinuxSecret(entry.service, entry.account, entry.value)
    } else {
      throw new Error(
        `Unsupported credential storage platform: ${process.platform}.`,
      )
    }
    clearCache()
    cache.set(credentialKeychainReadKey(entry), entry.value)
  })
}

export async function deleteSecret(
  address: CredentialAddress,
): Promise<'removed' | 'absent'> {
  assertCredentialKeychainMutationAllowed()
  return await withCredentialKeychainPrompt(async () => {
    let result: 'removed' | 'absent'
    if (process.platform === 'darwin') {
      result = interpretCredentialKeychainDelete(
        await runSecurity([
          'delete-generic-password',
          '-s',
          address.service,
          '-a',
          address.account,
        ]),
      )
    } else if (process.platform === 'win32') {
      result = await deleteWindowsSecret(address.service, address.account)
    } else if (process.platform === 'linux') {
      result = await deleteLinuxSecret(address.service, address.account)
    } else {
      result = 'absent'
    }
    clearCache()
    cache.set(credentialKeychainReadKey(address), undefined)
    return result
  })
}

async function runSecurity(
  args: string[],
): Promise<{ status: number | null; stdout: string }> {
  const result = await spawn('/usr/bin/security', args, {
    throws: false,
    stdio: 'pipe',
  })
  return { status: result.code, stdout: String(result.stdout) }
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
  if (process.env['VITEST'] || process.env['VITEST_WORKER_ID']) {
    throw new Error(
      'Tests must inject credential storage instead of changing the OS Keychain.',
    )
  }
}
