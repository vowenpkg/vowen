/**
 * @file The gh-token slot library: resolve, store, and org-reach probe. The
 *   token is NEVER printed. See docs/vowen/agents.md/gh-token-hygiene.md.
 *   The CLI entries live beside this file (run, metadata, capture-*).
 */

import crypto from 'node:crypto'

import { safeProcessEnv } from '../../process/safe-env.mts'
import { spawn } from '../../process/child-process.mts'

import { clearCache, CredentialKeychainReadError } from '../keychain/store.mts'

import { readKeychainCredential } from '../../ai/provider/credentials.mts'
import { readNativeGhCredential } from '../capture/gh-keyring.mts'
import { currentLocalPrincipal } from '../identity.mts'
import { runCredentialKeychainAccess } from '../keychain-access.mts'
import { persistManagedCredentialValue } from '../managed-value.mts'
import { writeGhKeychainCredential } from './keychain.mts'
import { orgReposReachable } from './org-reach.mts'
import { ghTokenIsUsable, isExpiringGhToken } from './token-predicates.mts'

export { ghTokenIsUsable, isExpiringGhToken, orgReposReachable }

const GH_TOKEN_SERVICE = 'vowen-security'
const GH_TOKEN_ACCOUNT = 'GH_TOKEN'

export type GhTokenResolution = {
  readonly __proto__?: null | undefined
  readonly source: 'cli' | 'env' | 'keychain'
  readonly token: string
}

export interface GhTokenResolveOptions {
  readonly attendedRetry?: boolean | undefined
}

let ghTokenGeneration = 0
let ghTokenRead:
  | {
      readonly expiresAt: number
      readonly generation: number
      readonly key: string
      pending: boolean
      readonly value: Promise<GhTokenResolution | undefined>
    }
  | undefined
let ghTokenEnvironment: string | undefined

export function clearGhTokenResolutionCache(): void {
  ghTokenGeneration += 1
  ghTokenRead = undefined
}

function inheritedGhToken(): string | undefined {
  const environmentToken = safeProcessEnv()?.['GH_TOKEN']
  if (environmentToken !== ghTokenEnvironment) {
    ghTokenEnvironment = environmentToken
    clearGhTokenResolutionCache()
  }
  return ghTokenIsUsable(environmentToken) ? environmentToken : undefined
}

type AttendedCredentialOutcome =
  | {
      readonly __proto__?: null | undefined
      readonly outcome: 'ready'
      readonly value: GhTokenResolution
    }
  | {
      readonly __proto__?: null | undefined
      readonly outcome: 'attention-required'
      readonly reason: 'uncertain-failure'
    }

async function readAttendedGhCredential(): Promise<AttendedCredentialOutcome> {
  try {
    const nativeToken = await readNativeGhCredential()
    if (ghTokenIsUsable(nativeToken)) {
      return {
        __proto__: null,
        outcome: 'ready' as const,
        value: { __proto__: null, source: 'cli' as const, token: nativeToken },
      }
    }
  } catch (error) {
    if (
      error instanceof CredentialKeychainReadError &&
      error.reason === 'cancelled'
    ) {
      throw error
    }
  }
  try {
    clearCache()
    const token = await readKeychainCredential({
      service: GH_TOKEN_SERVICE,
      account: GH_TOKEN_ACCOUNT,
    })
    return ghTokenIsUsable(token)
      ? {
          __proto__: null,
          outcome: 'ready' as const,
          value: { __proto__: null, source: 'keychain' as const, token },
        }
      : {
          __proto__: null,
          outcome: 'attention-required' as const,
          reason: 'uncertain-failure' as const,
        }
  } catch (error) {
    if (error instanceof CredentialKeychainReadError) {
      throw error
    }
    return {
      __proto__: null,
      outcome: 'attention-required' as const,
      reason: 'uncertain-failure' as const,
    }
  }
}

function shouldEvictResolvedGhToken(
  resolved: GhTokenResolution | undefined,
): boolean {
  return (
    !resolved || resolved.source === 'cli' || isExpiringGhToken(resolved.token)
  )
}

export async function resolveGhToken(
  options: GhTokenResolveOptions = {},
): Promise<GhTokenResolution | undefined> {
  const environmentToken = inheritedGhToken()
  if (environmentToken) {
    return { __proto__: null, source: 'env', token: environmentToken }
  }
  const principal = currentLocalPrincipal()
  const key = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'gh-token-slot-v1',
        principal.id,
        principal.username,
        GH_TOKEN_SERVICE,
        GH_TOKEN_ACCOUNT,
      ]),
    )
    .digest('hex')
  const existing = ghTokenRead
  if (
    existing &&
    existing.key === key &&
    existing.generation === ghTokenGeneration &&
    existing.expiresAt > Date.now() &&
    (options.attendedRetry !== true || existing.pending)
  ) {
    return await existing.value
  }
  if (options.attendedRetry !== true) {
    return undefined
  }
  const generation = ghTokenGeneration
  const entry: {
    expiresAt: number
    generation: number
    key: string
    pending: boolean
    value: Promise<GhTokenResolution | undefined>
  } = {
    key,
    generation,
    expiresAt: Date.now() + 8 * 60 * 60 * 1000,
    pending: true,
    value: Promise.resolve(undefined),
  }
  const value = runCredentialKeychainAccess<GhTokenResolution>({
    bindingId: key,
    mode: 'attended-retry',
    operation: readAttendedGhCredential,
  }).then(result =>
    generation === ghTokenGeneration && result.outcome === 'ready'
      ? result.value
      : undefined,
  )
  entry.value = value
  ghTokenRead = entry
  try {
    const resolved = await value
    entry.pending = false
    if (shouldEvictResolvedGhToken(resolved) && ghTokenRead === entry) {
      ghTokenRead = undefined
    }
    return resolved
  } catch (error) {
    entry.pending = false
    if (ghTokenRead === entry) {
      ghTokenRead = undefined
    }
    throw error
  }
}

export async function storeGhToken(token: string): Promise<void> {
  if (isExpiringGhToken(token)) {
    throw new Error(
      'Expiring GitHub CLI token (ghu_*) must not be cached in a static Keychain slot. Retrieve it on demand with `gh auth token` so `gh` can auto-refresh it.',
    )
  }
  const address = { service: GH_TOKEN_SERVICE, account: GH_TOKEN_ACCOUNT }
  clearGhTokenResolutionCache()
  try {
    await persistManagedCredentialValue(address, token, {
      read: readKeychainCredential,
      write: writeGhKeychainCredential,
    })
  } finally {
    clearGhTokenResolutionCache()
  }
}

export async function runWithGhToken(
  command: readonly string[],
  options: GhTokenResolveOptions = {},
): Promise<{ code: number | null }> {
  const resolution = await resolveGhToken(options)
  if (resolution === undefined) {
    throw new Error(
      'GitHub token unavailable. Where: gh/run. Saw no environment token; wanted GH_TOKEN. Fix: use the attended credential capture flow.',
    )
  }
  return await runWithResolvedGhToken(command, resolution)
}

export async function runWithResolvedGhToken(
  command: readonly string[],
  resolution: GhTokenResolution,
): Promise<{ code: number | null }> {
  const env: Record<string, string | undefined> = {
    ...safeProcessEnv(),
  }
  const useNativeGhAutoRefresh =
    command[0] === 'gh' &&
    resolution.source === 'cli' &&
    isExpiringGhToken(resolution.token)
  if (useNativeGhAutoRefresh) {
    delete env['GH_TOKEN']
    delete env['GITHUB_TOKEN']
  } else {
    env['GH_TOKEN'] = resolution.token
    if (resolution.source === 'cli') {
      delete env['GITHUB_TOKEN']
    }
  }
  const child = await spawn(command[0]!, command.slice(1), {
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    throws: false,
  })
  return { code: child.code ?? 0 }
}

export async function runWithGhTokenAttendedRetry(
  command: readonly string[],
): Promise<{ code: number | null }> {
  return await runWithGhToken(command, { attendedRetry: true })
}
