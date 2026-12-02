import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  credentialBindingId,
  currentLocalPrincipal,
} from '../../../../.vowen/scripts/auth/identity.mts'
import {
  activateCredentialProfile,
  CredentialProfileConflictError,
} from '../../../../.vowen/scripts/auth/profile.mts'
import { credentialKeychainAttentionPath } from '../../../../.vowen/scripts/paths/auth.mts'
import {
  CREDENTIAL_PROFILE_SCHEMA_VERSION,
  type CredentialAddress,
  type CredentialBinding,
  type CredentialBindingRecord,
  type CredentialLocalPrincipal,
  type CredentialProfile,
  type CredentialVerificationState,
} from '../../../../.vowen/scripts/auth/types.mts'

interface ResolveMockState {
  clearCalls: number
  fnoxReads: Record<string, string | undefined>
  readCalls: CredentialAddress[]
  readHandler: (address: CredentialAddress) => Promise<string | undefined>
  writeCalls: Array<CredentialAddress & { value: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.authResolveMocks')

const mockState: ResolveMockState = {
  clearCalls: 0,
  fnoxReads: {},
  readCalls: [],
  readHandler: async () => undefined,
  writeCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-resolve-fnox-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolveMocks')]
          export function readFnoxCredential(bindingId) {
            return state.fnoxReads[bindingId]
          }
        `,
      }
    }
    if (url === 'mock:auth-resolve-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authResolveMocks')]
          export function clearCache() {
            state.clearCalls += 1
          }
          export async function readSecret(address) {
            state.readCalls.push(address)
            return await state.readHandler(address)
          }
          export async function writeSecret(entry) {
            state.writeCalls.push(entry)
          }
        `,
      }
    }
    if (url === 'mock:auth-resolve-keychain-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function withCredentialKeychainPrompt(operation) {
            return await operation()
          }
          export async function withCredentialKeychainRead(_key, operation) {
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/resolve.mts') ||
      context.parentURL?.endsWith('/.vowen/scripts/auth/managed-value.mts')
    ) {
      if (specifier === './fnox-store.mts') {
        return { shortCircuit: true, url: 'mock:auth-resolve-fnox-store' }
      }
      if (specifier === './keychain/store.mts') {
        return { shortCircuit: true, url: 'mock:auth-resolve-keychain-store' }
      }
      if (specifier === './keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:auth-resolve-keychain-prompt' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  clearCredentialResolutionCache,
  readCatalogCredential,
  resolveCatalogCredential,
  selectCatalogCredential,
  selectedManagedCredentialAddress,
  withManagedCatalogCredentials,
  writeManagedCatalogCredential,
} = await import('../../../../.vowen/scripts/auth/resolve.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  clearCredentialResolutionCache()
  mockState.clearCalls = 0
  mockState.fnoxReads = {}
  mockState.readCalls.length = 0
  mockState.readHandler = async () => undefined
  mockState.writeCalls.length = 0
}

function withIsolatedStateDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-state-'))
  chmodSync(dir, 0o700)
  const previous = process.env['VOWEN_STATE_DIR']
  process.env['VOWEN_STATE_DIR'] = dir
  t.after(() => {
    if (previous === undefined) {
      delete process.env['VOWEN_STATE_DIR']
    } else {
      process.env['VOWEN_STATE_DIR'] = previous
    }
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeRecord(
  binding: CredentialBinding,
  state: CredentialVerificationState = 'stored',
): CredentialBindingRecord {
  return {
    binding,
    bindingId: credentialBindingId(binding),
    state,
  }
}

function makeProfile(
  records: readonly CredentialBindingRecord[],
  principal: CredentialLocalPrincipal = currentLocalPrincipal(),
  revision = 1,
): CredentialProfile {
  return {
    bindings: records,
    identities: [],
    localPrincipal: principal,
    revision,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: records.map(record => ({
      bindingId: record.bindingId,
      definitionId: record.binding.definitionId,
    })),
  }
}

function cratesBinding(
  account = 'crates-user',
  principal = currentLocalPrincipal(),
): CredentialBinding {
  return {
    definitionId: 'crates-api-token',
    localPrincipal: principal,
    provider: 'crates',
    purpose: 'api-token',
    realm: 'crates.io',
    scope: 'personal',
    storage: 'managed-keychain',
    subject: { account, kind: 'user' },
  }
}

function anthropicBinding(
  account = 'default',
  principal = currentLocalPrincipal(),
): CredentialBinding {
  return {
    definitionId: 'anthropic-api-key',
    localPrincipal: principal,
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account, kind: 'user' },
  }
}

test('resolveCatalogCredential and selectCatalogCredential validate definitions, profiles, and bindings', async () => {
  resetMocks()
  const principal = currentLocalPrincipal()

  await assert.rejects(() => resolveCatalogCredential('unknown-definition'), {
    message: /Credential definition is unavailable/,
  })

  const emptyProfile = makeProfile([], principal)
  assert.throws(
    () => selectCatalogCredential('unknown-definition', emptyProfile),
    { message: /Credential definition is unavailable/ },
  )

  const noProfile = await resolveCatalogCredential('anthropic-api-key', {
    profile: async () => undefined,
  })
  assert.equal(noProfile.status, 'unavailable')
  assert.equal(noProfile.reason, 'profile-unavailable')

  const noBinding = await resolveCatalogCredential('anthropic-api-key', {
    currentPrincipal: () => principal,
    profile: async () => emptyProfile,
  })
  assert.equal(noBinding.status, 'unavailable')
  assert.equal(noBinding.reason, 'binding-unavailable')

  // Mismatched catalog field (wrong provider/purpose/scope/storage/subject)
  const badProviderRecord = makeRecord({
    ...anthropicBinding('default', principal),
    provider: 'openai',
  })
  await assert.rejects(
    () =>
      resolveCatalogCredential('anthropic-api-key', {
        currentPrincipal: () => principal,
        profile: async () => makeProfile([badProviderRecord], principal),
      }),
    { message: /Credential binding does not match its definition/ },
  )

  // Invalid fixed realm
  const badFixedRealm = makeRecord({
    ...anthropicBinding('default', principal),
    realm: 'not-global',
  })
  await assert.rejects(
    () =>
      resolveCatalogCredential('anthropic-api-key', {
        currentPrincipal: () => principal,
        profile: async () => makeProfile([badFixedRealm], principal),
      }),
    { message: /Credential binding realm is invalid/ },
  )

  // Invalid required realm ('global' is forbidden when realm.kind === 'required')
  const badRequiredRealm = makeRecord({
    definitionId: 'slack-user-token',
    localPrincipal: principal,
    provider: 'slack',
    purpose: 'user-token',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'user', kind: 'user' },
  })
  await assert.rejects(
    () =>
      resolveCatalogCredential('slack-user-token', {
        currentPrincipal: () => principal,
        profile: async () => makeProfile([badRequiredRealm], principal),
      }),
    { message: /Credential binding realm is invalid/ },
  )
})

test('resolveCatalogCredential and readCatalogCredential resolve environment and fnox sources', async t => {
  resetMocks()
  const stateDir = withIsolatedStateDir(t)
  assert.ok(stateDir)
  const principal = currentLocalPrincipal()
  const fnoxRec = makeRecord(anthropicBinding('alice', principal))
  const profile = makeProfile([fnoxRec], principal)

  // Environment override wins
  const envResolved = await resolveCatalogCredential('anthropic-api-key', {
    currentPrincipal: () => principal,
    env: { ANTHROPIC_API_KEY: 'sk-from-env' },
    profile: async () => profile,
  })
  assert.equal(envResolved.status, 'resolved')
  assert.equal(envResolved.source, 'environment')
  assert.equal(envResolved.value, 'sk-from-env')

  // Default env fallback via safeProcessEnv (ensure key is unset for fnox path)
  const prevKey = process.env['ANTHROPIC_API_KEY']
  delete process.env['ANTHROPIC_API_KEY']
  t.after(() => {
    if (prevKey !== undefined) {
      process.env['ANTHROPIC_API_KEY'] = prevKey
    }
  })

  // fnox unavailable
  const fnoxMissing = await resolveCatalogCredential('anthropic-api-key', {
    currentPrincipal: () => principal,
    profile: async () => profile,
  })
  assert.equal(fnoxMissing.status, 'unavailable')
  assert.equal(fnoxMissing.reason, 'fnox-credential-unavailable')

  // fnox available + readCatalogCredential
  mockState.fnoxReads[fnoxRec.bindingId] = 'sk-from-fnox'
  assert.equal(
    await readCatalogCredential('anthropic-api-key', {
      currentPrincipal: () => principal,
      profile: async () => profile,
    }),
    'sk-from-fnox',
  )
})

test('resolveCatalogCredential resolves managed-keychain caching, retries, and failures', async t => {
  resetMocks()
  withIsolatedStateDir(t)
  const principal = currentLocalPrincipal()
  const cratesRec = makeRecord(cratesBinding('crates-acct', principal))
  const profile = makeProfile([cratesRec], principal)

  // Background mode before cache populated -> keychain-attention-required
  const bgMissing = await resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    profile: async () => profile,
  })
  assert.equal(bgMissing.status, 'unavailable')
  assert.equal(bgMissing.reason, 'keychain-attention-required')
  assert.equal(
    await readCatalogCredential('crates-api-token', {
      currentPrincipal: () => principal,
      profile: async () => profile,
    }),
    undefined,
  )

  // Attended-retry when read returns undefined -> caught and reported unavailable
  const emptyRetry = await resolveCatalogCredential('crates-api-token', {
    clear: () => {
      mockState.clearCalls += 1
    },
    currentPrincipal: () => principal,
    mode: 'attended-retry',
    profile: async () => profile,
    read: async () => undefined,
  })
  assert.equal(emptyRetry.status, 'unavailable')
  assert.equal(emptyRetry.reason, 'keychain-attention-required')

  // Attended-retry concurrent calls share in-flight promise, then background hits cache
  let resolveRead!: (value: string) => void
  let signalReadStarted!: () => void
  const readStarted = new Promise<void>(resolve => {
    signalReadStarted = resolve
  })
  let readInvocations = 0
  const pendingRead = () =>
    new Promise<string>(resolve => {
      readInvocations += 1
      resolveRead = resolve
      signalReadStarted()
    })

  const first = resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    mode: 'attended-retry',
    profile: async () => profile,
    read: pendingRead,
  })
  const second = resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    mode: 'attended-retry',
    profile: async () => profile,
    read: pendingRead,
  })
  await readStarted
  resolveRead('crates-live-token')

  const [res1, res2] = await Promise.all([first, second])
  assert.equal(readInvocations, 1)
  assert.equal(res1.value, 'crates-live-token')
  assert.equal(res2.value, 'crates-live-token')
  assert.equal(res1.source, 'managed-keychain')

  // Background mode now hits settled cache entry without calling read again
  const cachedBg = await resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    mode: 'background',
    profile: async () => profile,
    read: async () => 'should-not-be-called',
  })
  assert.equal(cachedBg.value, 'crates-live-token')

  // Clear specific binding cache
  clearCredentialResolutionCache({ binding: cratesRec.binding })
  const afterClear = await resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    mode: 'background',
    profile: async () => profile,
  })
  assert.equal(afterClear.status, 'unavailable')

  // Invalidate cache entry mid-flight -> returns undefined
  const invalidated = await resolveCatalogCredential('crates-api-token', {
    currentPrincipal: () => principal,
    mode: 'attended-retry',
    profile: async () => profile,
    read: async () => {
      clearCredentialResolutionCache({ binding: cratesRec.binding })
      return 'stale-value'
    },
  })
  assert.equal(invalidated.status, 'unavailable')

  // Reject operation in runCredentialKeychainAccess by making attention file unsafe
  const attentionPath = credentialKeychainAttentionPath()
  chmodSync(attentionPath, 0o644)
  await assert.rejects(
    () =>
      resolveCatalogCredential('crates-api-token', {
        currentPrincipal: () => principal,
        mode: 'attended-retry',
        profile: async () => profile,
        read: async () => 'unreachable',
      }),
    /Credential keychain-attention\.json permissions are unsafe|permissions are unsafe/,
  )
})

test('selectedManagedCredentialAddress and writeManagedCatalogCredential handle validation, conflicts, and defaults', async t => {
  resetMocks()
  withIsolatedStateDir(t)
  const principal = currentLocalPrincipal()

  await assert.rejects(
    () => selectedManagedCredentialAddress('unknown-definition'),
    { message: /Credential definition is unavailable/ },
  )

  await assert.rejects(
    () =>
      selectedManagedCredentialAddress('crates-api-token', {
        profile: async () => undefined,
      }),
    {
      message: /Credential binding is unavailable\. Where: credential profile/,
    },
  )

  await assert.rejects(
    () =>
      selectedManagedCredentialAddress('crates-api-token', {
        currentPrincipal: () => principal,
        profile: async () => makeProfile([], principal),
      }),
    {
      message:
        /Credential binding is unavailable\. Where: credential selection/,
    },
  )

  const fnoxRec = makeRecord(anthropicBinding('alice', principal))
  await assert.rejects(
    () =>
      selectedManagedCredentialAddress('anthropic-api-key', {
        currentPrincipal: () => principal,
        profile: async () => makeProfile([fnoxRec], principal),
      }),
    { message: /Credential binding uses protected storage/ },
  )

  const recA = makeRecord(cratesBinding('acct-a', principal), 'selected')
  const recB = makeRecord(cratesBinding('acct-b', principal), 'selected')
  const profileA = makeProfile([recA], principal, 1)
  const profileB = makeProfile([recB], principal, 2)

  const address = await selectedManagedCredentialAddress('crates-api-token', {
    currentPrincipal: () => principal,
    profile: async () => profileA,
  })
  assert.equal(address.account, 'acct-a')

  // Selection changed between initial read and lock acquisition
  let profileCalls = 0
  await assert.rejects(
    () =>
      writeManagedCatalogCredential('crates-api-token', 'new-secret', {
        currentPrincipal: () => principal,
        lock: async (_file, op) => await op(),
        profile: async () => {
          profileCalls += 1
          return profileCalls === 1 ? profileA : profileB
        },
      }),
    { message: /Credential selection changed.*before storage write/ },
  )

  // Already stored record skips activation
  const storedRec = makeRecord(
    cratesBinding('acct-stored', principal),
    'stored',
  )
  const storedProfile = makeProfile([storedRec], principal, 1)
  let activateCount = 0
  let readValue: string | undefined
  await writeManagedCatalogCredential('crates-api-token', 'stored-secret', {
    activate: async () => {
      activateCount += 1
      return storedProfile
    },
    clear: () => {
      mockState.clearCalls += 1
    },
    currentPrincipal: () => principal,
    lock: async (_file, op) => await op(),
    profile: async () => storedProfile,
    read: async () => readValue,
    write: async entry => {
      readValue = entry.value
    },
  })
  assert.equal(activateCount, 0)
  assert.equal(readValue, 'stored-secret')

  // Activation conflict where refreshed selection changed bindingId -> throws
  let conflictProfileCalls = 0
  await assert.rejects(
    () =>
      writeManagedCatalogCredential('crates-api-token', 'sec-1', {
        activate: async () => {
          throw new CredentialProfileConflictError('activation')
        },
        clear: () => undefined,
        currentPrincipal: () => principal,
        lock: async (_file, op) => await op(),
        profile: async () => {
          conflictProfileCalls += 1
          return conflictProfileCalls <= 2 ? profileA : profileB
        },
        read: async () => 'sec-1',
      }),
    { message: /Credential selection changed.*after storage write/ },
  )

  // Activation conflict where refreshed record is already stored -> returns cleanly
  let storedAfterConflictCalls = 0
  const profileAStored = makeProfile(
    [{ ...recA, state: 'stored' }],
    principal,
    2,
  )
  await writeManagedCatalogCredential('crates-api-token', 'sec-2', {
    activate: async () => {
      throw new CredentialProfileConflictError('activation')
    },
    clear: () => undefined,
    currentPrincipal: () => principal,
    lock: async (_file, op) => await op(),
    profile: async () => {
      storedAfterConflictCalls += 1
      return storedAfterConflictCalls <= 2 ? profileA : profileAStored
    },
    read: async () => 'sec-2',
  })

  // Activation conflict resolved on retry attempt 1
  const profileARev2 = makeProfile([recA], principal, 2)
  let retryProfileCalls = 0
  let retryActivateCalls = 0
  await writeManagedCatalogCredential('crates-api-token', 'sec-3', {
    activate: async activation => {
      retryActivateCalls += 1
      if (retryActivateCalls === 1) {
        throw new CredentialProfileConflictError('activation')
      }
      assert.equal(activation.expectedRevision, 2)
      return profileARev2
    },
    clear: () => undefined,
    currentPrincipal: () => principal,
    lock: async (_file, op) => await op(),
    profile: async () => {
      retryProfileCalls += 1
      return retryProfileCalls <= 2 ? profileA : profileARev2
    },
    read: async () => 'sec-3',
  })
  assert.equal(retryActivateCalls, 2)

  // Persistent conflict after 2 attempts rethrows CredentialProfileConflictError
  await assert.rejects(
    () =>
      writeManagedCatalogCredential('crates-api-token', 'sec-4', {
        activate: async () => {
          throw new CredentialProfileConflictError('activation')
        },
        clear: () => undefined,
        currentPrincipal: () => principal,
        lock: async (_file, op) => await op(),
        profile: async () => profileA,
        read: async () => 'sec-4',
      }),
    CredentialProfileConflictError,
  )

  // Non-conflict error on attempt 0 rethrows immediately
  await assert.rejects(
    () =>
      writeManagedCatalogCredential('crates-api-token', 'sec-5', {
        activate: async () => {
          throw new Error('disk full')
        },
        clear: () => undefined,
        currentPrincipal: () => principal,
        lock: async (_file, op) => await op(),
        profile: async () => profileA,
        read: async () => 'sec-5',
      }),
    { message: 'disk full' },
  )

  // Full default-options integration against isolated VOWEN_STATE_DIR
  await activateCredentialProfile({
    bindings: [recA],
    expectedRevision: 0,
    identities: [],
    localPrincipal: principal,
    selections: [
      { bindingId: recA.bindingId, definitionId: 'crates-api-token' },
    ],
  })
  let savedSecret: string | undefined
  mockState.readHandler = async () => savedSecret
  // Override writeSecret via mockState by intercepting store:
  await writeManagedCatalogCredential(
    'crates-api-token',
    'real-default-token',
    {
      read: async () => savedSecret,
      write: async entry => {
        savedSecret = entry.value
      },
    },
  )
  // Also exercise default writeSecret / readSecret / clearCache fallbacks
  mockState.readHandler = async () => 'from-mock-store'
  await writeManagedCatalogCredential('crates-api-token', 'from-mock-store')
  assert.ok(mockState.clearCalls > 0)
  assert.ok(mockState.readCalls.length > 0)
})

test('withManagedCatalogCredentials validates inputs, locks bindings, and activates selected state', async t => {
  resetMocks()
  withIsolatedStateDir(t)
  const principal = currentLocalPrincipal()

  await assert.rejects(
    () => withManagedCatalogCredentials([], {}, async () => 'nope'),
    { message: /Credential definitions are unavailable/ },
  )

  await assert.rejects(
    () =>
      withManagedCatalogCredentials(
        ['crates-api-token', 'crates-api-token'],
        {},
        async () => 'nope',
      ),
    { message: /Credential definitions are invalid/ },
  )

  await assert.rejects(
    () =>
      withManagedCatalogCredentials(
        ['crates-api-token'],
        { profile: async () => undefined },
        async () => 'nope',
      ),
    {
      message: /Credential binding is unavailable\. Where: credential profile/,
    },
  )

  const recA = makeRecord(cratesBinding('acct-a', principal), 'selected')
  const recB = makeRecord(cratesBinding('acct-b', principal), 'selected')
  const profileA = makeProfile([recA], principal, 1)
  const profileB = makeProfile([recB], principal, 2)

  // Changed selection inside lock throws
  let calls = 0
  await assert.rejects(
    () =>
      withManagedCatalogCredentials(
        ['crates-api-token'],
        {
          currentPrincipal: () => principal,
          lock: async (_file, op) => await op(),
          profile: async () => {
            calls += 1
            return calls === 1 ? profileA : profileB
          },
        },
        async () => 'ok',
      ),
    { message: /Credential selection changed/ },
  )

  // activateStored: false skips activation
  let activated = 0
  const skippedResult = await withManagedCatalogCredentials(
    ['crates-api-token'],
    {
      activate: async () => {
        activated += 1
        return profileA
      },
      activateStored: false,
      currentPrincipal: () => principal,
      lock: async (_file, op) => await op(),
      profile: async () => profileA,
    },
    async creds => creds[0]!.address.account,
  )
  assert.equal(skippedResult, 'acct-a')
  assert.equal(activated, 0)

  // Already stored record returns early without calling activate
  const storedProfile = makeProfile(
    [{ ...recA, state: 'stored' }],
    principal,
    1,
  )
  await withManagedCatalogCredentials(
    ['crates-api-token'],
    {
      activate: async () => {
        activated += 1
        return storedProfile
      },
      currentPrincipal: () => principal,
      lock: async (_file, op) => await op(),
      profile: async () => storedProfile,
    },
    async () => 'ok',
  )
  assert.equal(activated, 0)

  // Selected record transitions to stored via default activateCredentialProfile + lock
  const otherStored = makeRecord(anthropicBinding('other', principal), 'stored')
  await activateCredentialProfile({
    bindings: [recA, otherStored],
    expectedRevision: 0,
    identities: [],
    localPrincipal: principal,
    selections: [
      { bindingId: recA.bindingId, definitionId: 'crates-api-token' },
      { bindingId: otherStored.bindingId, definitionId: 'anthropic-api-key' },
    ],
  })
  const lockedResult = await withManagedCatalogCredentials(
    ['crates-api-token'],
    {},
    async creds => {
      assert.equal(creds.length, 1)
      return creds[0]!.record.bindingId
    },
  )
  assert.equal(lockedResult, recA.bindingId)
})

test('resolve.mts defensive guards reject undeclared storage and clear undefined ready reads', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-guards-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const runnerPath = path.join(dir, 'runner.mts')
  const resolveUrl = pathToFileURL(
    path.resolve('.vowen/scripts/auth/resolve.mts'),
  ).href
  const catalogUrl = pathToFileURL(
    path.resolve('.vowen/scripts/auth/catalog.mts'),
  ).href
  const identityUrl = pathToFileURL(
    path.resolve('.vowen/scripts/auth/identity.mts'),
  ).href

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetParent = ${JSON.stringify(resolveUrl)}
const catalogReal = ${JSON.stringify(catalogUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:guard-catalog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from \${JSON.stringify(catalogReal)}
          import { credentialDefinition as realCredentialDefinition } from \${JSON.stringify(catalogReal)}
          export function credentialDefinition(id) {
            if (id === 'custom-storage-def') {
              return {
                allowedScopes: ['personal'],
                allowedStorage: ['custom-vault'],
                definitionId: 'custom-storage-def',
                provider: 'custom',
                purpose: 'api-token',
                realm: { kind: 'fixed', value: 'global' },
                subjectKinds: ['user'],
              }
            }
            return realCredentialDefinition(id)
          }
        \`,
      }
    }
    if (url === 'mock:guard-keychain-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function runCredentialKeychainAccess() {
            return { outcome: 'ready', value: undefined }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetParent) {
      if (specifier === './catalog.mts') return { shortCircuit: true, url: 'mock:guard-catalog' }
      if (specifier === './keychain-access.mts') return { shortCircuit: true, url: 'mock:guard-keychain-access' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  writeFileSync(
    runnerPath,
    `
import assert from 'node:assert/strict'
import { credentialBindingId } from ${JSON.stringify(identityUrl)}
import { resolveCatalogCredential } from ${JSON.stringify(resolveUrl)}

const principal = { id: 'uid:1', username: 'guard' }
const customBinding = {
  definitionId: 'custom-storage-def',
  localPrincipal: principal,
  provider: 'custom',
  purpose: 'api-token',
  realm: 'global',
  scope: 'personal',
  storage: 'custom-vault',
  subject: { account: 'acct', kind: 'user' },
}
const customBindingId = credentialBindingId(customBinding)
await assert.rejects(
  () =>
    resolveCatalogCredential('custom-storage-def', {
      currentPrincipal: () => principal,
      profile: async () => ({
        bindings: [{ binding: customBinding, bindingId: customBindingId, state: 'stored' }],
        identities: [],
        localPrincipal: principal,
        revision: 1,
        schemaVersion: 1,
        selections: [{ bindingId: customBindingId, definitionId: 'custom-storage-def' }],
      }),
    }),
  { message: /Credential storage is unavailable/ },
)

const managedBinding = {
  definitionId: 'crates-api-token',
  localPrincipal: principal,
  provider: 'crates',
  purpose: 'api-token',
  realm: 'crates.io',
  scope: 'personal',
  storage: 'managed-keychain',
  subject: { account: 'acct', kind: 'user' },
}
const managedBindingId = credentialBindingId(managedBinding)
const res = await resolveCatalogCredential('crates-api-token', {
  currentPrincipal: () => principal,
  mode: 'attended-retry',
  profile: async () => ({
    bindings: [{ binding: managedBinding, bindingId: managedBindingId, state: 'stored' }],
    identities: [],
    localPrincipal: principal,
    revision: 1,
    schemaVersion: 1,
    selections: [{ bindingId: managedBindingId, definitionId: 'crates-api-token' }],
  }),
})
assert.equal(res.status, 'unavailable')
`,
    'utf8',
  )

  const child = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, runnerPath],
    { encoding: 'utf8' },
  )
  assert.equal(child.status, 0, child.stderr)
})
