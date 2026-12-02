import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { credentialBindingId } from '../../../../../.vowen/scripts/auth/identity.mts'
import type {
  CredentialOnePasswordSource,
  OnePasswordFieldLookup,
} from '../../../../../.vowen/scripts/auth/one-password.mts'
import { isVowenTokenValue } from '../../../../../.vowen/scripts/auth/one-password.mts'
import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'
import {
  clearCredentialResolutionCache as realClearCredentialResolutionCache,
  selectCatalogCredential as realSelectCatalogCredential,
} from '../../../../../.vowen/scripts/auth/resolve.mts'
import type { SecretResolver } from '../../../../../.vowen/scripts/auth/resolvers.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../../.vowen/scripts/auth/types.mts'
import type {
  CredentialAddress,
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../../.vowen/scripts/auth/types.mts'

const TOKEN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/auth/socket/token.mts',
    import.meta.url,
  ),
)
const TOKEN_URL = pathToFileURL(TOKEN_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.auth.socket.token.mocks')

interface TokenMockState {
  clearCacheCalls: number
  readCredentialProfile: () => Promise<CredentialProfile | undefined>
  readOnePasswordField: (
    lookup: OnePasswordFieldLookup,
  ) => Promise<string | undefined>
  readSecret: (address: CredentialAddress) => Promise<string | undefined>
  readSourceMetadata: (
    bindingId: string,
  ) => Promise<CredentialOnePasswordSource | undefined>
  readSourceValue: (
    source: CredentialOnePasswordSource,
  ) => Promise<string | undefined>
  secretResolversFromSetting: (
    repoRoot: string,
  ) => Promise<readonly SecretResolver[]>
  selectCatalogCredential: typeof realSelectCatalogCredential
  withManagedCatalogCredentials: (
    definitionIds: readonly string[],
    config: Record<string, unknown>,
    operation: (
      credentials: ReadonlyArray<{
        address: CredentialAddress
        record: CredentialBindingRecord
      }>,
    ) => Promise<unknown>,
  ) => Promise<unknown>
  writeManagedCredential: (
    entry: CredentialAddress & { value: string },
  ) => Promise<void>
  writeTokenToKeychain: (token: string) => Promise<void>
  clearCredentialResolutionCache: typeof realClearCredentialResolutionCache
  isVowenTokenValue: typeof isVowenTokenValue
}

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'vowen-test-user',
}

const OTHER_PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:2000',
  username: 'other-user',
}

function makeBinding(
  overrides: Partial<CredentialBinding> = {},
): CredentialBinding {
  return {
    definitionId: 'socket-api-token',
    localPrincipal: PRINCIPAL,
    provider: 'socket',
    purpose: 'api-token',
    realm: 'vowen-org',
    scope: 'vowen-security',
    storage: 'managed-keychain',
    subject: { account: 'bot-account', kind: 'user' },
    ...overrides,
  }
}

function makeProfile(binding: CredentialBinding): CredentialProfile {
  const bindingId = credentialBindingId(binding)
  return {
    bindings: [{ binding, bindingId, state: 'selected' }],
    identities: [],
    localPrincipal: binding.localPrincipal,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [{ definitionId: binding.definitionId, bindingId }],
  }
}

function makeAddress(binding: CredentialBinding): CredentialAddress {
  return {
    account: binding.subject.account,
    service: `${binding.localPrincipal.username}/${binding.scope}/${binding.provider}/${binding.realm}/${binding.purpose}`,
  }
}

function makeSource(bindingId: string): CredentialOnePasswordSource {
  return {
    account: 'a'.repeat(26),
    bindingId,
    field: 'token',
    item: 'b'.repeat(26),
    vault: 'c'.repeat(26),
  }
}

const state: TokenMockState = {
  clearCacheCalls: 0,
  readCredentialProfile: async () => undefined,
  readOnePasswordField: async () => undefined,
  readSecret: async () => undefined,
  readSourceMetadata: async () => undefined,
  readSourceValue: async () => undefined,
  secretResolversFromSetting: async () => [],
  selectCatalogCredential: realSelectCatalogCredential,
  withManagedCatalogCredentials: async (_ids, _config, operation) => {
    const binding = makeBinding()
    return await operation([
      {
        address: makeAddress(binding),
        record: {
          binding,
          bindingId: credentialBindingId(binding),
          state: 'selected',
        },
      },
    ])
  },
  writeManagedCredential: async () => undefined,
  writeTokenToKeychain: async () => undefined,
  clearCredentialResolutionCache: options => {
    state.clearCacheCalls += 1
    realClearCredentialResolutionCache(options)
  },
  isVowenTokenValue,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const RESOLVE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function clearCredentialResolutionCache(options) {
  return state.clearCredentialResolutionCache(options)
}
export function selectCatalogCredential(definitionId, profile) {
  return state.selectCatalogCredential(definitionId, profile)
}
export function withManagedCatalogCredentials(definitionIds, config, operation) {
  return state.withManagedCatalogCredentials(definitionIds, config, operation)
}
`)

const RESOLVERS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function secretResolversFromSetting(repoRoot) {
  return state.secretResolversFromSetting(repoRoot)
}
`)

const ONE_PASSWORD_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function isVowenTokenValue(value) {
  return state.isVowenTokenValue(value)
}
export function readCredentialOnePasswordSource(bindingId) {
  return state.readSourceMetadata(bindingId)
}
export function readCredentialOnePasswordValue(source) {
  return state.readSourceValue(source)
}
export function readOnePasswordField(lookup) {
  return state.readOnePasswordField(lookup)
}
`)

const KEYCHAIN_STORE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function readSecret(address) {
  return state.readSecret(address)
}
`)

const SOCKET_KEYCHAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function writeVowenManagedCredential(entry) {
  return state.writeManagedCredential(entry)
}
`)

const TOKEN_STORAGE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function writeTokenToKeychain(token) {
  return state.writeTokenToKeychain(token)
}
`)

const PROFILE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.socket.token.mocks')]
export function readCredentialProfile() {
  return state.readCredentialProfile()
}
`)

const MANAGED_VALUE_MOCK_URL = inlineModule(`
export async function persistManagedCredentialValue(address, value, options = {}) {
  const initial = await options.read(address)
  if (initial === value) {
    return
  }
  await options.write({ ...address, value })
  const readback = await options.read(address)
  if (readback !== value) {
    throw new Error('Credential storage did not confirm the new value.')
  }
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TOKEN_URL) {
      if (specifier === '../resolve.mts') {
        return { shortCircuit: true, url: RESOLVE_MOCK_URL }
      }
      if (specifier === '../resolvers.mts') {
        return { shortCircuit: true, url: RESOLVERS_MOCK_URL }
      }
      if (specifier === '../one-password.mts') {
        return { shortCircuit: true, url: ONE_PASSWORD_MOCK_URL }
      }
      if (specifier === '../keychain/store.mts') {
        return { shortCircuit: true, url: KEYCHAIN_STORE_MOCK_URL }
      }
      if (specifier === './keychain.mts') {
        return { shortCircuit: true, url: SOCKET_KEYCHAIN_MOCK_URL }
      }
      if (specifier === '../../setup/security/lib/token-storage.mts') {
        return { shortCircuit: true, url: TOKEN_STORAGE_MOCK_URL }
      }
      if (specifier === '../profile.mts') {
        return { shortCircuit: true, url: PROFILE_MOCK_URL }
      }
      if (specifier === '../managed-value.mts') {
        return { shortCircuit: true, url: MANAGED_VALUE_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})
after(() => hook.deregister())

const { VOWEN_TOKEN_ENVIRONMENTS, resolveVowenApiToken } =
  await import('../../../../../.vowen/scripts/auth/socket/token.mts')

beforeEach(() => {
  const defaultBinding = makeBinding()
  state.clearCacheCalls = 0
  state.readCredentialProfile = async () => undefined
  state.readOnePasswordField = async () => undefined
  state.readSecret = async () => undefined
  state.readSourceMetadata = async () => undefined
  state.readSourceValue = async () => undefined
  state.secretResolversFromSetting = async () => []
  state.selectCatalogCredential = (_definitionId, profile) =>
    profile.bindings[0]
  state.withManagedCatalogCredentials = async (_ids, _config, operation) =>
    await operation([
      {
        address: makeAddress(defaultBinding),
        record: {
          binding: defaultBinding,
          bindingId: credentialBindingId(defaultBinding),
          state: 'selected',
        },
      },
    ])
  state.writeManagedCredential = async () => undefined
  state.writeTokenToKeychain = async () => undefined
})

test('resolveVowenApiToken resolves and validates environment aliases', async t => {
  assert.deepEqual(VOWEN_TOKEN_ENVIRONMENTS, [
    'SOCKET_API_TOKEN',
    'SOCKET_API_KEY',
  ])

  assert.deepEqual(
    await resolveVowenApiToken({
      env: { SOCKET_API_TOKEN: 'vowen-token-123' },
    }),
    { token: 'vowen-token-123', source: 'environment' },
  )

  assert.deepEqual(
    await resolveVowenApiToken({
      env: { SOCKET_API_KEY: 'vowen-alias-456' },
    }),
    { token: 'vowen-alias-456', source: 'environment' },
  )

  assert.deepEqual(
    await resolveVowenApiToken({
      env: { SOCKET_API_TOKEN: 'invalid token with spaces' },
    }),
    { reason: 'environment-invalid' },
  )

  // Default env lookup via safeProcessEnv() when options.env is omitted.
  const prevToken = process.env['SOCKET_API_TOKEN']
  const prevKey = process.env['SOCKET_API_KEY']
  process.env['SOCKET_API_TOKEN'] = 'process-env-token'
  delete process.env['SOCKET_API_KEY']
  t.after(() => {
    if (prevToken === undefined) {
      delete process.env['SOCKET_API_TOKEN']
    } else {
      process.env['SOCKET_API_TOKEN'] = prevToken
    }
    if (prevKey === undefined) {
      delete process.env['SOCKET_API_KEY']
    } else {
      process.env['SOCKET_API_KEY'] = prevKey
    }
  })

  assert.deepEqual(await resolveVowenApiToken(), {
    token: 'process-env-token',
    source: 'environment',
  })
})

test('resolveVowenApiToken reports profile, owner, selection, and storage unavailability', async () => {
  // Profile unavailable (uses default readCredentialProfile mock returning undefined).
  assert.deepEqual(await resolveVowenApiToken({ env: {} }), {
    reason: 'profile-unavailable',
  })

  // Profile owner mismatch throws regular Error -> credential-operation-failed.
  const binding = makeBinding()
  const profile = makeProfile(binding)
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => OTHER_PRINCIPAL,
    }),
    { reason: 'credential-operation-failed' },
  )

  // No selected binding -> binding-unavailable.
  state.selectCatalogCredential = realSelectCatalogCredential
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => ({
        ...profile,
        bindings: [],
        selections: [],
      }),
      currentPrincipal: () => PRINCIPAL,
    }),
    { reason: 'binding-unavailable' },
  )

  // Real selectCatalogCredential with fnox storage hits scope/storage guard -> binding-storage-unavailable.
  const fnoxBinding = makeBinding({ storage: 'fnox' })
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => makeProfile(fnoxBinding),
      currentPrincipal: () => PRINCIPAL,
    }),
    { reason: 'binding-storage-unavailable' },
  )

  // Non-vowen-security scope also triggers binding-storage-unavailable.
  state.selectCatalogCredential = (_definitionId, prof) => prof.bindings[0]
  const personalBinding = makeBinding({ scope: 'personal' })
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => makeProfile(personalBinding),
      currentPrincipal: () => PRINCIPAL,
    }),
    { reason: 'binding-storage-unavailable' },
  )

  // Mismatched expectedBindingId -> binding-changed.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      expectedBindingId: 'f'.repeat(64),
    }),
    { reason: 'binding-changed' },
  )
})

test('resolveVowenApiToken reads managed keychain and handles refresh and failures', async () => {
  const binding = makeBinding()
  const bindingId = credentialBindingId(binding)
  const profile = makeProfile(binding)

  // Happy path from default readSecret mock.
  state.readSecret = async () => 'stored-keychain-token'
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      expectedBindingId: bindingId,
    }),
    { token: 'stored-keychain-token', source: 'managed-keychain' },
  )

  // Refresh ignores cached keychain value and fails with credential-absent when 1Password is disabled.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      read: async () => 'stored-keychain-token',
      refresh: true,
      allowOnePassword: false,
    }),
    { reason: 'credential-absent' },
  )

  // Keychain read throws generic Error -> keychain-read-failed.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      read: async () => {
        throw new Error('keychain locked')
      },
    }),
    { reason: 'keychain-read-failed' },
  )

  // Keychain read throws CredentialOperationError -> preserves error.code.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      read: async () => {
        throw new CredentialOperationError('native-keychain-unavailable')
      },
    }),
    { reason: 'native-keychain-unavailable' },
  )

  // Selection changes right after keychain read -> binding-changed.
  const altBinding = makeBinding({ realm: 'other-org' })
  const altProfile = makeProfile(altBinding)
  let readCount = 0
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => {
        readCount += 1
        return readCount === 1 ? profile : altProfile
      },
      currentPrincipal: () => PRINCIPAL,
      read: async () => 'stored-keychain-token',
    }),
    { reason: 'binding-changed' },
  )
})

test('resolveVowenApiToken resolves from 1Password, caches to keychain, and handles lock-time failures', async () => {
  const binding = makeBinding()
  const bindingId = credentialBindingId(binding)
  const profile = makeProfile(binding)
  const source = makeSource(bindingId)

  // 1. Inside withManagedCatalogCredentials, if keychain read hits non-refresh value, returns managed-keychain.
  let preRead = 0
  assert.deepEqual(
    {
      ...(await resolveVowenApiToken({
        env: {},
        profile: async () => profile,
        currentPrincipal: () => PRINCIPAL,
        allowOnePassword: true,
        read: async () => {
          preRead += 1
          return preRead === 1 ? undefined : 'raced-keychain-token'
        },
      })),
    },
    { token: 'raced-keychain-token', source: 'managed-keychain' },
  )

  // 2. Inside withManagedCatalogCredentials, binding mismatch throws binding-changed.
  const wrongBinding = makeBinding({ realm: 'wrong-org' })
  state.withManagedCatalogCredentials = async (_ids, _config, operation) =>
    await operation([
      {
        address: makeAddress(wrongBinding),
        record: {
          binding: wrongBinding,
          bindingId: credentialBindingId(wrongBinding),
          state: 'selected',
        },
      },
    ])
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
    }),
    { reason: 'binding-changed' },
  )

  // Restore matching withManagedCatalogCredentials.
  state.withManagedCatalogCredentials = async (_ids, _config, operation) =>
    await operation([
      {
        address: makeAddress(binding),
        record: { binding, bindingId, state: 'selected' },
      },
    ])

  // 3. Missing or mismatched source metadata -> source-unavailable.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      sourceMetadata: async () => makeSource('d'.repeat(64)),
    }),
    { reason: 'source-unavailable' },
  )

  // sourceMetadata throws -> source-metadata-invalid.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      sourceMetadata: async () => {
        throw new Error('corrupt metadata')
      },
    }),
    { reason: 'source-metadata-invalid' },
  )

  // 4. Invalid 1Password value -> source-unavailable; throwing -> source-command-failed.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      sourceMetadata: async () => source,
      sourceValue: async () => 'bad value with space',
    }),
    { reason: 'source-unavailable' },
  )

  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      sourceMetadata: async () => source,
      sourceValue: async () => {
        throw new Error('op failed')
      },
    }),
    { reason: 'source-command-failed' },
  )

  // 5. allowKeychain: false skips keychain read/write and returns one-password directly.
  state.readSourceMetadata = async () => source
  state.readSourceValue = async () => 'op-direct-token'
  assert.deepEqual(
    {
      ...(await resolveVowenApiToken({
        env: {},
        profile: async () => profile,
        currentPrincipal: () => PRINCIPAL,
        allowKeychain: false,
        allowOnePassword: true,
      })),
    },
    { token: 'op-direct-token', source: 'one-password' },
  )

  // 6. Full write + readback via default writeVowenManagedCredential and readSecret mocks.
  let cachedInKeychain: string | undefined
  state.readSecret = async () => cachedInKeychain
  state.writeManagedCredential = async entry => {
    cachedInKeychain = entry.value
  }
  assert.deepEqual(
    {
      ...(await resolveVowenApiToken({
        env: {},
        profile: async () => profile,
        currentPrincipal: () => PRINCIPAL,
        allowOnePassword: true,
      })),
    },
    { token: 'op-direct-token', source: 'one-password' },
  )
  assert.equal(cachedInKeychain, 'op-direct-token')
  assert.ok(state.clearCacheCalls >= 2)

  // 7. Write failure reports keychain-write-failed; readback mismatch/throw reports keychain-readback-failed.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      refresh: true,
      read: async () => 'stale-token',
      write: async () => {
        throw new Error('write refused')
      },
    }),
    { reason: 'keychain-write-failed' },
  )

  let readbackAttempts = 0
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      profile: async () => profile,
      currentPrincipal: () => PRINCIPAL,
      allowOnePassword: true,
      refresh: true,
      read: async () => {
        readbackAttempts += 1
        if (readbackAttempts <= 2) {
          return undefined
        }
        throw new Error('readback failed')
      },
      write: async () => undefined,
    }),
    { reason: 'keychain-readback-failed' },
  )
})

test('resolveVowenApiToken runs secretManagerFallback for eligible reasons', async () => {
  const cachedTokens: string[] = []
  const onePasswordResolver: SecretResolver = {
    name: 'one-password',
    diagnose: async () => 'ok',
    discover: async () => 'op-fallback-token',
  }
  const vaultResolver: SecretResolver = {
    name: 'vault',
    diagnose: async () => 'ok',
    discover: async () => 'vault-fallback-token',
  }
  const failingResolver: SecretResolver = {
    name: 'bitwarden',
    diagnose: async () => 'ok',
    discover: async () => {
      throw new Error('bw locked')
    },
  }
  const pendingOpResolver: SecretResolver = {
    name: 'one-password',
    diagnose: async () => 'pending',
    discover: async () => {
      throw new CredentialOperationError('one-password-auth-pending')
    },
  }

  // Configured secretResolvers: skips failing resolver and invalid value, resolves from vault -> secret-manager.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      secretResolvers: [
        failingResolver,
        {
          name: 'empty',
          diagnose: async () => 'empty',
          discover: async () => undefined,
        },
        vaultResolver,
      ],
      writeToken: token => {
        cachedTokens.push(token)
      },
    }),
    { token: 'vault-fallback-token', source: 'secret-manager' },
  )
  assert.deepEqual(cachedTokens, ['vault-fallback-token'])

  // Configured secretResolvers with one-password + discoverValue + throwing writeToken (swallowed).
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      secretResolvers: [onePasswordResolver],
      discoverValue: async () => 'discovered-op-token',
      writeToken: () => {
        throw new Error('cache write failed')
      },
    }),
    { token: 'discovered-op-token', source: 'one-password' },
  )

  // Configured secretResolvers auth-pending error surfaces one-password-auth-pending.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      secretResolvers: [pendingOpResolver],
    }),
    { reason: 'one-password-auth-pending' },
  )

  // Configured secretResolvers all miss -> returns original resolution reason.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      secretResolvers: [failingResolver],
    }),
    { reason: 'profile-unavailable' },
  )

  // Omitting secretResolvers loads secretResolversFromSetting(REPO_ROOT).
  let defaultWrittenToken: string | undefined
  state.writeTokenToKeychain = async token => {
    defaultWrittenToken = token
  }
  state.secretResolversFromSetting = async () => [onePasswordResolver]
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
    }),
    { token: 'op-fallback-token', source: 'one-password' },
  )
  assert.equal(defaultWrittenToken, 'op-fallback-token')

  // When secretResolversFromSetting throws, falls back to onePasswordSecretFallback.
  state.secretResolversFromSetting = async () => {
    throw new Error('settings unavailable')
  }
  state.readOnePasswordField = async () => 'default-op-field-token'
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      allowKeychain: false,
    }),
    { token: 'default-op-field-token', source: 'one-password' },
  )

  // onePasswordSecretFallback with discoverValue and auth-pending vs generic error.
  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      discoverValue: async () => 'custom-discovered-token',
      writeToken: () => undefined,
    }),
    { token: 'custom-discovered-token', source: 'one-password' },
  )

  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      discoverValue: async () => {
        throw new CredentialOperationError('one-password-auth-pending')
      },
    }),
    { reason: 'one-password-auth-pending' },
  )

  assert.deepEqual(
    await resolveVowenApiToken({
      env: {},
      allowOnePassword: true,
      discoverValue: async () => {
        throw new Error('network error')
      },
    }),
    { reason: 'profile-unavailable' },
  )
})

test('resolveVowenApiToken falls back to default discovery tags when catalog metadata is absent', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-nocatalog-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const catalogMockPath = path.join(dir, 'catalog-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')

  writeFileSync(
    catalogMockPath,
    'export function credentialDefinition() { return undefined }\n',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(TOKEN_URL)} && specifier === '../catalog.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(catalogMockPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )
  writeFileSync(
    runnerPath,
    `import assert from 'node:assert/strict'
import { resolveVowenApiToken } from ${JSON.stringify(TOKEN_URL)}
let seenLookup
const result = await resolveVowenApiToken({
  env: {},
  profile: async () => undefined,
  allowOnePassword: true,
  allowKeychain: false,
  secretResolvers: [{
    name: 'one-password',
    diagnose: async () => 'ok',
    discover: async lookup => {
      seenLookup = lookup
      return 'fallback-tag-token'
    },
  }],
})
assert.deepEqual(result, { token: 'fallback-tag-token', source: 'one-password' })
assert.deepEqual(seenLookup, {
  tags: ['vowen', 'socket', 'api-token'],
  fieldLabels: ['token', 'credential', 'password'],
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, runnerPath],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(run.status, 0, run.stderr)
})
