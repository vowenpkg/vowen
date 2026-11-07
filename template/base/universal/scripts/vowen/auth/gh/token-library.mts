/**
 * @file The gh-token slot library: resolve, store, and org-reach probe. The
 *   token is NEVER printed. See docs/vowen/agents.md/gh-token-hygiene.md.
 *   The CLI entries live beside this file (run, metadata, capture-*).
 */

import crypto from 'node:crypto'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import { clearCache, CredentialKeychainReadError } from '../keychain/store.mts'

import { readKeychainCredential } from '../../ai/provider-credentials.mts'
import { currentLocalPrincipal } from '../identity.mts'
import { runCredentialKeychainAccess } from '../keychain-access.mts'
import { persistManagedCredentialValue } from '../managed-value.mts'
import { writeGhKeychainCredential } from './keychain.mts'

const GH_TOKEN_SERVICE = 'keel-security'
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

export function ghTokenIsUsable(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 20
}

function inheritedGhToken(): string | undefined {
  const environmentToken = safeProcessEnv()?.['GH_TOKEN']
  if (environmentToken !== ghTokenEnvironment) {
    ghTokenEnvironment = environmentToken
    clearGhTokenResolutionCache()
  }
  return ghTokenIsUsable(environmentToken) ? environmentToken : undefined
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
  const value = runCredentialKeychainAccess({
    bindingId: key,
    mode: 'attended-retry',
    operation: async () => {
      try {
        clearCache()
        const token = await readKeychainCredential({
          service: GH_TOKEN_SERVICE,
          account: GH_TOKEN_ACCOUNT,
        })
        return ghTokenIsUsable(token)
          ? { __proto__: null, outcome: 'ready' as const, value: token }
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
    },
  }).then(result =>
    generation === ghTokenGeneration && result.outcome === 'ready'
      ? { __proto__: null, source: 'keychain' as const, token: result.value }
      : undefined,
  )
  entry.value = value
  ghTokenRead = entry
  try {
    const resolved = await value
    entry.pending = false
    if (!resolved && ghTokenRead === entry) {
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
    GH_TOKEN: resolution.token,
  }
  if (resolution.source === 'cli') {
    delete env['GITHUB_TOKEN']
  }
  const child = await spawn(command[0]!, command.slice(1), {
    env,
    stdio: 'inherit',
    shell: isWin32(),
    throws: false,
  })
  return { code: child.code ?? 0 }
}

export async function runWithGhTokenAttendedRetry(
  command: readonly string[],
): Promise<{ code: number | null }> {
  return await runWithGhToken(command, { attendedRetry: true })
}

export function orgReposReachable(token: string): boolean {
  try {
    const probe = spawnSync(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        'repos/example-org/vowen',
        '--silent',
      ],
      {
        env: { ...safeProcessEnv(), GH_TOKEN: token },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
      },
    )
    return probe.error === undefined && probe.status === 0
  } catch {
    return false
  }
}
