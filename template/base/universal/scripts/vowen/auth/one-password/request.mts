import crypto from 'node:crypto'
import process from 'node:process'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import {
  CredentialKeychainReadError,
  credentialKeychainReadKey,
} from '../keychain/store.mts'
import { withCredentialKeychainRead } from '../keychain-prompt.mts'
import { CredentialOperationError } from '../operation-error.mts'

export type OnePasswordReadResultKind =
  | 'text'
  | 'json'
  | 'items'
  | 'account'
  | 'fields'
  | 'readiness'
  | 'authorization'

export interface OnePasswordReadOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly resultKind?: OnePasswordReadResultKind | undefined
}

const pendingRequests = new Map<string, Promise<unknown>>()
let localReadQueue: Promise<void> = Promise.resolve()
let localReadEpoch = 0

export async function withOnePasswordRead<T>(
  account: string,
  args: readonly string[],
  operation: () => T | Promise<T>,
  options?: OnePasswordReadOptions | undefined,
): Promise<T> {
  const config = { __proto__: null, ...options }
  const env = config.env ?? safeProcessEnv() ?? {}
  const environment = Object.entries(env)
    .filter(
      ([name]) =>
        name.startsWith('OP_') ||
        name === 'ONE_PASSWORD_ACCOUNT' ||
        name === 'HOME' ||
        name === 'XDG_CONFIG_HOME',
    )
    .toSorted(([left], [right]) => left.localeCompare(right))
  const environmentFingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(environment))
    .digest('hex')
  const key = credentialKeychainReadKey({
    service: 'one-password',
    account: JSON.stringify([
      account,
      args,
      config.resultKind ?? 'text',
      environmentFingerprint,
    ]),
  })
  const pending = pendingRequests.get(key)
  if (pending !== undefined) {
    return await (pending as Promise<T>)
  }
  let request: Promise<T>
  if (process.platform === 'darwin') {
    request = performOnePasswordRead(key, operation)
  } else {
    const requestEpoch = localReadEpoch
    request = localReadQueue.then(async () => {
      if (requestEpoch !== localReadEpoch) {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      return await performOnePasswordRead(key, operation, () => {
        localReadEpoch += 1
      })
    })
    localReadQueue = request.then(
      () => undefined,
      () => undefined,
    )
  }
  request = request.finally(() => clearPendingRequest(key, request))
  pendingRequests.set(key, request)
  return await request
}

async function performOnePasswordRead<Value>(
  key: string,
  operation: () => Value | Promise<Value>,
  onFailure?: (() => void) | undefined,
): Promise<Value> {
  try {
    return await withCredentialKeychainRead(key, async () => await operation())
  } catch (error) {
    onFailure?.()
    if (
      error instanceof CredentialKeychainReadError ||
      errorCode(error) === 'ERR_CREDENTIAL_KEYCHAIN_ATTENTION' ||
      errorCode(error) === 'ETIMEDOUT'
    ) {
      throw new CredentialOperationError('one-password-auth-pending')
    }
    if (error instanceof CredentialOperationError) {
      throw error
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}

function clearPendingRequest(key: string, request: Promise<unknown>): void {
  if (pendingRequests.get(key) === request) {
    pendingRequests.delete(key)
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}
