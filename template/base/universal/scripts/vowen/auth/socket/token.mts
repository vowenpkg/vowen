import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { readSecret } from '../keychain/store.mts'
import { buildCredentialAddress } from '../binding.mts'
import {
  assertCredentialProfileOwner,
  currentLocalPrincipal,
} from '../identity.mts'
import { persistManagedCredentialValue } from '../managed-value.mts'
import { CredentialOperationError } from '../operation-error.mts'
import { credentialDefinition } from '../catalog.mts'
import {
  isKeelTokenValue,
  readCredentialOnePasswordSource,
  readCredentialOnePasswordValue,
  readOnePasswordField,
} from '../one-password.mts'
import { secretResolversFromSetting } from '../resolvers.mts'
import type { SecretResolver } from '../resolvers.mts'
import type { OnePasswordFieldLookup } from '../one-password.mts'
import { readCredentialProfile } from '../profile.mts'
import {
  clearCredentialResolutionCache,
  selectCatalogCredential,
  withManagedCatalogCredentials,
} from '../resolve.mts'
import { writeKeelManagedCredential } from './keychain.mts'
import { writeTokenToKeychain } from '../../setup/security/lib/token-storage.mts'
import type { CredentialOnePasswordSource } from '../one-password.mts'
import type { CredentialWriteOptions } from '../resolve.mts'
import type { CredentialBindingRecord } from '../types.mts'

const KEEL_TOKEN_DEFINITION = 'keel-api-token'
const KEEL_TOKEN_ONE_PASSWORD = credentialDefinition(
  KEEL_TOKEN_DEFINITION,
)?.onePassword
// keel-api-token-env: bootstrap -- normalize workflow credentials at the resolver boundary.
export const KEEL_TOKEN_ENVIRONMENTS = [
  'KEEL_API_TOKEN_FOR_CLI_AND_SFW',
  'KEEL_API_TOKEN',
  'KEEL_API_KEY',
] as const

export interface KeelTokenResolution {
  readonly token?: string | undefined
  readonly source?:
    | 'environment'
    | 'managed-keychain'
    | 'one-password'
    | 'secret-manager'
    | undefined
  readonly reason?: string | undefined
}

export interface KeelTokenOptions extends CredentialWriteOptions {
  readonly refresh?: boolean | undefined
  readonly allowOnePassword?: boolean | undefined
  readonly allowKeychain?: boolean | undefined
  readonly expectedBindingId?: string | undefined
  readonly sourceMetadata?:
    | ((bindingId: string) => Promise<CredentialOnePasswordSource | undefined>)
    | undefined
  readonly sourceValue?:
    | ((
        source: CredentialOnePasswordSource,
      ) => Promise<string | undefined> | string | undefined)
    | undefined
  readonly discoverValue?:
    | ((
        tags: readonly string[],
        fieldLabels: readonly string[],
      ) => Promise<string | undefined> | string | undefined)
    | undefined
  readonly secretResolvers?: readonly SecretResolver[] | undefined
  readonly writeToken?: ((token: string) => void | Promise<void>) | undefined
}

class KeelCredentialUnavailable extends Error {
  readonly reason: string
  constructor(reason: string) {
    super('Keel credential unavailable')
    this.reason = reason
  }
}

async function selectedKeelCredential(
  config: KeelTokenOptions,
): Promise<CredentialBindingRecord> {
  const opts = { __proto__: null, ...config } as typeof config
  const profile = await (opts.profile ?? readCredentialProfile)()
  if (!profile) {
    throw new KeelCredentialUnavailable('profile-unavailable')
  }
  assertCredentialProfileOwner(
    profile,
    (opts.currentPrincipal ?? currentLocalPrincipal)(),
  )
  const selected = selectCatalogCredential(KEEL_TOKEN_DEFINITION, profile)
  if (!selected) {
    throw new KeelCredentialUnavailable('binding-unavailable')
  }
  if (
    selected.binding.scope !== 'keel-security' ||
    selected.binding.storage !== 'managed-keychain'
  ) {
    throw new KeelCredentialUnavailable('binding-storage-unavailable')
  }
  if (opts.expectedBindingId && selected.bindingId !== opts.expectedBindingId) {
    throw new KeelCredentialUnavailable('binding-changed')
  }
  return selected
}

async function assertSelectedKeelCredential(
  bindingId: string,
  config: KeelTokenOptions,
): Promise<void> {
  if ((await selectedKeelCredential(config)).bindingId !== bindingId) {
    throw new KeelCredentialUnavailable('binding-changed')
  }
}

function resolveKeelEnvironmentToken(
  config: KeelTokenOptions,
): KeelTokenResolution | undefined {
  const environment = config.env ?? safeProcessEnv() ?? {}
  for (const name of KEEL_TOKEN_ENVIRONMENTS) {
    const value = environment[name]
    if (value) {
      return isKeelTokenValue(value)
        ? { token: value, source: 'environment' }
        : { reason: 'environment-invalid' }
    }
  }
  return undefined
}

async function readStoredKeelCredential(
  expected: CredentialBindingRecord,
  config: KeelTokenOptions,
): Promise<KeelTokenResolution | undefined> {
  const stored = await (config.read ?? readSecret)(
    buildCredentialAddress(expected.binding),
  )
  await assertSelectedKeelCredential(expected.bindingId, config)
  return isKeelTokenValue(stored) && !config.refresh
    ? { token: stored, source: 'managed-keychain' }
    : undefined
}

// The keel's 1Password tag convention: `keel` + provider + purpose.
const DISCOVERY_TAGS = KEEL_TOKEN_ONE_PASSWORD?.tags ?? [
  'keel',
  'socket',
  'api-token',
]
const DISCOVERY_FIELD_LABELS = ['token', 'credential', 'password'] as const

export async function resolveKeelApiToken(
  options: KeelTokenOptions = {},
): Promise<KeelTokenResolution> {
  const opts = { __proto__: null, ...options }
  const environment = resolveKeelEnvironmentToken(opts)
  if (environment !== undefined) {
    return environment
  }
  let failureReason = 'credential-operation-failed'
  let resolution: KeelTokenResolution
  try {
    const expected = await selectedKeelCredential(opts)
    if (opts.allowKeychain !== false) {
      failureReason = 'keychain-read-failed'
      const stored = await readStoredKeelCredential(expected, opts)
      if (stored !== undefined) {
        return stored
      }
    }
    if (!opts.allowOnePassword) {
      throw new KeelCredentialUnavailable('credential-absent')
    }
    const result = await withManagedCatalogCredentials(
      [KEEL_TOKEN_DEFINITION],
      {
        ...opts,
        activateStored:
          opts.allowKeychain !== false && opts.allowOnePassword === true,
      },
      async selected => {
        const credential = selected[0]!
        if (credential.record.bindingId !== expected.bindingId) {
          throw new KeelCredentialUnavailable('binding-changed')
        }
        if (opts.allowKeychain !== false) {
          failureReason = 'keychain-read-failed'
          const stored = await (opts.read ?? readSecret)(credential.address)
          await assertSelectedKeelCredential(expected.bindingId, opts)
          if (isKeelTokenValue(stored) && !opts.refresh) {
            return {
              __proto__: null,
              token: stored,
              source: 'managed-keychain' as const,
            }
          }
        }
        failureReason = 'source-metadata-invalid'
        const source = await (
          opts.sourceMetadata ?? readCredentialOnePasswordSource
        )(expected.bindingId)
        if (!source || source.bindingId !== expected.bindingId) {
          throw new KeelCredentialUnavailable('source-unavailable')
        }
        failureReason = 'source-command-failed'
        const value = await (
          opts.sourceValue ?? readCredentialOnePasswordValue
        )(source)
        if (!isKeelTokenValue(value)) {
          throw new KeelCredentialUnavailable('source-unavailable')
        }
        await assertSelectedKeelCredential(expected.bindingId, opts)
        if (opts.allowKeychain === false) {
          return {
            __proto__: null,
            token: value,
            source: 'one-password' as const,
          }
        }
        clearCredentialResolutionCache()
        failureReason = 'keychain-write-failed'
        await persistManagedCredentialValue(credential.address, value, {
          ...opts,
          write: async entry => {
            failureReason = 'keychain-write-failed'
            return (opts.write ?? writeKeelManagedCredential)(entry)
          },
          read: async address => {
            failureReason = 'keychain-readback-failed'
            return (opts.read ?? readSecret)(address)
          },
        })
        clearCredentialResolutionCache()
        await assertSelectedKeelCredential(expected.bindingId, opts)
        return {
          __proto__: null,
          token: value,
          source: 'one-password' as const,
        }
      },
    )
    await assertSelectedKeelCredential(expected.bindingId, opts)
    resolution = result
  } catch (error) {
    resolution = {
      reason:
        error instanceof KeelCredentialUnavailable
          ? error.reason
          : error instanceof CredentialOperationError
            ? error.code
            : failureReason,
    }
  }
  if (
    resolution.token === undefined &&
    opts.allowOnePassword === true &&
    FALLBACK_ELIGIBLE_REASONS.includes(
      resolution.reason as (typeof FALLBACK_ELIGIBLE_REASONS)[number],
    )
  ) {
    const fallback = await secretManagerFallback(opts)
    if (fallback !== undefined) {
      return fallback
    }
  }
  return resolution
}

// The fallback answers an absent or unselected binding. A selection switch or
// storage rejection is a concurrent-selection condition; never answer it.
const FALLBACK_ELIGIBLE_REASONS = [
  'binding-unavailable',
  'credential-absent',
  'profile-unavailable',
] as const

async function secretManagerFallback(
  config: KeelTokenOptions,
): Promise<KeelTokenResolution | undefined> {
  const opts = { __proto__: null, ...config } as KeelTokenOptions
  const lookup: OnePasswordFieldLookup = {
    tags: DISCOVERY_TAGS,
    fieldLabels:
      KEEL_TOKEN_ONE_PASSWORD?.fieldLabels ?? DISCOVERY_FIELD_LABELS,
    ...(KEEL_TOKEN_ONE_PASSWORD === undefined
      ? {}
      : {
          titlePatterns: KEEL_TOKEN_ONE_PASSWORD.itemTitles,
          vault: KEEL_TOKEN_ONE_PASSWORD.vault,
        }),
  }
  if (opts.secretResolvers !== undefined) {
    return await configuredSecretManagerFallback(
      opts,
      lookup,
      opts.secretResolvers,
    )
  }
  try {
    const { REPO_ROOT } = await import('../../paths.mts')
    return await configuredSecretManagerFallback(
      opts,
      lookup,
      await secretResolversFromSetting(REPO_ROOT),
    )
  } catch {
    // Settings unavailable: the default 1Password lookup still applies.
    return await onePasswordSecretFallback(opts, lookup)
  }
}

async function onePasswordSecretFallback(
  config: KeelTokenOptions,
  lookup: OnePasswordFieldLookup,
): Promise<KeelTokenResolution | undefined> {
  const opts = { __proto__: null, ...config } as KeelTokenOptions
  try {
    const discovered = opts.discoverValue
      ? await opts.discoverValue(lookup.tags, lookup.fieldLabels)
      : await readOnePasswordField(lookup)
    return await cacheSecretManagerValue(
      discovered,
      'one-password',
      opts.writeToken,
      opts.allowKeychain !== false,
    )
  } catch (error) {
    return isOnePasswordAuthPending(error)
      ? { reason: 'one-password-auth-pending' }
      : undefined
  }
}

async function configuredSecretManagerFallback(
  config: KeelTokenOptions,
  lookup: OnePasswordFieldLookup,
  resolvers: readonly SecretResolver[],
): Promise<KeelTokenResolution | undefined> {
  const opts = { __proto__: null, ...config } as KeelTokenOptions
  for (let index = 0, { length } = resolvers; index < length; index += 1) {
    const resolver = resolvers[index]!
    try {
      const discovered = opts.discoverValue
        ? await opts.discoverValue(lookup.tags, lookup.fieldLabels)
        : await resolver.discover(lookup)
      const result = await cacheSecretManagerValue(
        discovered,
        resolver.name === 'one-password' ? 'one-password' : 'secret-manager',
        opts.writeToken,
        opts.allowKeychain !== false,
      )
      if (result !== undefined) {
        return result
      }
    } catch (error) {
      if (isOnePasswordAuthPending(error)) {
        return { reason: 'one-password-auth-pending' }
      }
    }
  }
  return undefined
}

function isOnePasswordAuthPending(error: unknown): boolean {
  return (
    error instanceof CredentialOperationError &&
    error.code === 'one-password-auth-pending'
  )
}

async function cacheSecretManagerValue(
  value: unknown,
  source: 'one-password' | 'secret-manager',
  write?: ((token: string) => void | Promise<void>) | undefined,
  allowKeychain = true,
): Promise<KeelTokenResolution | undefined> {
  if (!isKeelTokenValue(value)) {
    return undefined
  }
  if (allowKeychain) {
    try {
      const persist = write ?? writeTokenToKeychain
      await persist(value)
    } catch {
      // The current lookup remains usable when local caching fails.
    }
  }
  return { token: value, source }
}
