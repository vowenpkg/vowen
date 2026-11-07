import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { isKeelTokenValue } from '../../../auth/one-password.mts'
import { resolveKeelApiToken } from '../../../../../scripts/vowen/auth/vowen/token.mts'
import { readTokenFromKeychain } from './token-storage.mts'
import type { SecretResolver } from '../../../auth/resolvers.mts'

export interface TokenLookup {
  readonly token: string | undefined
  readonly source:
    | 'env'
    | 'keychain'
    | 'one-password'
    | 'secret-manager'
    | undefined
}

export interface ApiTokenOptions {
  readonly readKeychain?:
    | (() => string | undefined | Promise<string | undefined>)
    | undefined
  readonly secretResolvers?: readonly SecretResolver[] | undefined
}

let memo: Promise<TokenLookup> | undefined

export function clearApiTokenMemo(): void {
  memo = undefined
}

export async function probeApiTokenResolution(
  environment: Readonly<
    Record<string, string | undefined>
  > = safeProcessEnv() ?? {},
): Promise<TokenLookup> {
  // keel-api-token-env: bootstrap -- inspect both supported aliases.
  for (const name of ['KEEL_API_TOKEN', 'KEEL_API_KEY']) {
    if (environment[name]) {
      if (isKeelTokenValue(environment[name])) {
        return { token: environment[name], source: 'env' }
      }
      return { token: undefined, source: undefined }
    }
  }
  return { token: undefined, source: undefined }
}

export async function findApiToken(
  options: ApiTokenOptions = {},
): Promise<TokenLookup> {
  if (memo) {
    return memo
  }
  const pending = resolveApiToken(options)
  memo = pending
  try {
    return await pending
  } catch (error) {
    if (memo === pending) {
      memo = undefined
    }
    throw error
  }
}

async function resolveApiToken(config: ApiTokenOptions): Promise<TokenLookup> {
  const opts = { __proto__: null, ...config } as typeof config
  const cheap = await probeApiTokenResolution()
  if (cheap.token) {
    return cheap
  }
  let allowKeychain = true
  let stored: string | undefined
  try {
    stored = await (opts.readKeychain ?? readTokenFromKeychain)()
  } catch {
    // A broken or locked Keychain must not prevent the configured source from
    // supplying the token to this one child process.
    allowKeychain = false
  }
  if (isKeelTokenValue(stored)) {
    return { token: stored, source: 'keychain' }
  }
  const result = await resolveKeelApiToken({
    allowOnePassword: true,
    allowKeychain,
    ...(opts.secretResolvers === undefined
      ? {}
      : { secretResolvers: opts.secretResolvers }),
  })
  return {
    token: result.token,
    source: result.token
      ? result.source === 'environment'
        ? 'env'
        : result.source === 'one-password'
          ? 'one-password'
          : result.source === 'secret-manager'
            ? 'secret-manager'
            : 'keychain'
      : undefined,
  }
}

export function propagateToEnv(token: string): void {
  const environment = safeProcessEnv()
  if (!environment) {
    return
  }
  // keel-api-token-env: bootstrap -- normalize both tool environment aliases.
  for (const name of ['KEEL_API_TOKEN', 'KEEL_API_KEY']) {
    if (!environment[name]) {
      environment[name] = token
    }
  }
}
