import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { CredentialKeychainPromptCoordinationError } from '../../../../../.vowen/scripts/auth/keychain/prompt/client.mts'
import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'
import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'
import type { ManagedCatalogCredential } from '../../../../../.vowen/scripts/auth/resolve.mts'
import type { FireworksCredential } from '../../../../../.vowen/scripts/ai/fireworks/keys.mts'

interface FireworksStoreMockState {
  clearCalls: number
  withManagedCatalogCredentials?:
    | (<T>(
        definitionIds: readonly string[],
        config: unknown,
        operation: (
          credentials: readonly ManagedCatalogCredential[],
        ) => Promise<T>,
      ) => Promise<T>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.fireworks-store.test.mocks')
const mockState: FireworksStoreMockState = { clearCalls: 0 }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/fireworks/store.mts'),
).href
const RESOLVE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/resolve.mts'),
).href
const MOCK_QUERY = '?fireworks-store-mock=1'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RESOLVE_URL) {
        return { ...resolved, url: `${RESOLVE_URL}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${RESOLVE_URL}${MOCK_QUERY}`) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
const state = globalThis[Symbol.for('vowen.fireworks-store.test.mocks')]
export function clearCredentialResolutionCache() {
  state.clearCalls += 1
}
export async function withManagedCatalogCredentials(definitionIds, config, operation) {
  if (!state.withManagedCatalogCredentials) {
    throw new Error('mock withManagedCatalogCredentials not configured')
  }
  return await state.withManagedCatalogCredentials(definitionIds, config, operation)
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { saveFireworksCredential } =
  await import('../../../../../.vowen/scripts/ai/fireworks/store.mts')

const SAMPLE_CREDENTIAL: FireworksCredential = {
  apiKey: 'fw_new_key',
  accountId: 'acct-1',
  keyId: 'key-1',
  userName: 'accounts/acct-1/users/alice',
}

function makeManagedCredentials(realm = 'acct-1'): ManagedCatalogCredential[] {
  return [
    {
      address: { service: 'svc-acct', account: 'acct-slot' },
      record: {
        bindingId: 'b'.repeat(64),
        definitionId: 'fireworks-account-id',
        state: 'selected',
        binding: {
          definitionId: 'fireworks-account-id',
          realm,
          storage: 'managed-keychain',
          account: 'acct-slot',
          service: 'svc-acct',
        },
      } as unknown as ManagedCatalogCredential['record'],
    },
    {
      address: { service: 'svc-key', account: 'key-slot' },
      record: {
        bindingId: 'c'.repeat(64),
        definitionId: 'fireworks-api-key',
        state: 'selected',
        binding: {
          definitionId: 'fireworks-api-key',
          realm,
          storage: 'managed-keychain',
          account: 'key-slot',
          service: 'svc-key',
        },
      } as unknown as ManagedCatalogCredential['record'],
    },
  ]
}

describe('fireworks-store', () => {
  beforeEach(() => {
    mockState.clearCalls = 0
    mockState.withManagedCatalogCredentials = undefined
  })

  it('saves account ID and API key through default managed wrapper and clears cache', async () => {
    const store = new Map<string, string>()
    let seenIds: readonly string[] = []
    mockState.withManagedCatalogCredentials = async (
      definitionIds,
      _config,
      operation,
    ) => {
      seenIds = definitionIds
      return await operation(makeManagedCredentials('acct-1'))
    }

    await saveFireworksCredential(SAMPLE_CREDENTIAL, {
      read: async ({ service, account }) => store.get(`${service}:${account}`),
      write: async ({ service, account, value }) => {
        store.set(`${service}:${account}`, value)
      },
      remove: async ({ service, account }) => {
        store.delete(`${service}:${account}`)
      },
      revoke: async () => {
        throw new Error('should not revoke on success')
      },
    })

    assert.deepEqual(seenIds, ['fireworks-account-id', 'fireworks-api-key'])
    assert.equal(store.get('svc-acct:acct-slot'), 'acct-1')
    assert.equal(store.get('svc-key:key-slot'), 'fw_new_key')
    assert.equal(mockState.clearCalls, 1)
  })

  it('uses default options when omitted and revokes on realm mismatch', async () => {
    mockState.withManagedCatalogCredentials = async (
      _definitionIds,
      _config,
      operation,
    ) => await operation(makeManagedCredentials('other-realm'))

    let revokedCred: FireworksCredential | undefined
    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          revoke: async cred => {
            revokedCred = cred
          },
        }),
      /Could not save Fireworks credentials\. The new key was revoked/,
    )
    assert.deepEqual(revokedCred, SAMPLE_CREDENTIAL)
    assert.equal(mockState.clearCalls, 0)

    // Also test calling with no options object at all (default `options = {}`)
    mockState.withManagedCatalogCredentials = async () => {
      throw new CredentialOperationError('keychain-write-failed')
    }
    await assert.rejects(
      () => saveFireworksCredential({ ...SAMPLE_CREDENTIAL, userName: 'bad' }),
      /Could not save or revoke the new Fireworks key/,
    )
  })

  it('restores previous values and removes newly created entries on confirmation failure', async () => {
    const store = new Map<string, string>([['svc-acct:acct-slot', 'old-acct']])
    let readSecondCalls = 0
    let revoked = false

    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          managed: async (_ids, operation) =>
            await operation(makeManagedCredentials('acct-1')),
          read: async ({ service, account }) => {
            if (service === 'svc-key') {
              readSecondCalls += 1
              // 1st read: previous (undefined); 2nd read: confirmation mismatch; 3rd read in restore: stored value
              if (readSecondCalls === 1) {
                return undefined
              }
              if (readSecondCalls === 2) {
                return 'stale-value'
              }
            }
            return store.get(`${service}:${account}`)
          },
          write: async ({ service, account, value }) => {
            store.set(`${service}:${account}`, value)
          },
          remove: async ({ service, account }) => {
            store.delete(`${service}:${account}`)
          },
          revoke: async () => {
            revoked = true
          },
        }),
      /Could not save Fireworks credentials\. The new key was revoked/,
    )

    assert.equal(revoked, true)
    assert.equal(store.get('svc-acct:acct-slot'), 'old-acct')
    assert.equal(store.has('svc-key:key-slot'), false)
  })

  it('skips restore for unchanged slots and handles restore failures and attention errors', async () => {
    // 1. Slot read during restore does not match slot.value -> skipped via `continue`
    let acctReads = 0
    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          managed: async (_ids, operation) =>
            await operation(makeManagedCredentials('acct-1')),
          read: async ({ service }) => {
            if (service === 'svc-acct') {
              acctReads += 1
              return acctReads === 1
                ? 'prev'
                : acctReads === 2
                  ? 'acct-1'
                  : 'changed-externally'
            }
            return undefined
          },
          write: async () => {},
          remove: async () => {
            throw new Error('should not remove skipped slot')
          },
          revoke: async () => {},
        }),
      /Could not save Fireworks credentials/,
    )

    // 2. Non-attention error during restore -> restored = false
    let writeCalls = 0
    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          managed: async (_ids, operation) =>
            await operation(makeManagedCredentials('acct-1')),
          read: async ({ service }) =>
            service === 'svc-acct' ? 'acct-1' : undefined,
          write: async () => {
            writeCalls += 1
            if (writeCalls > 1) {
              throw new Error('disk full')
            }
          },
          remove: async () => {},
          revoke: async () => {},
        }),
      /Could not restore Fireworks credentials after a storage failure/,
    )

    // 3. Attention error during restore breaks early
    let restoreReads = 0
    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          managed: async (_ids, operation) =>
            await operation(makeManagedCredentials('acct-1')),
          read: async ({ service }) => {
            if (service === 'svc-key') {
              restoreReads += 1
              if (restoreReads === 3) {
                throw new CredentialKeychainReadError('cancelled', 1)
              }
              return restoreReads === 1 ? undefined : 'wrong'
            }
            return 'acct-1'
          },
          write: async () => {},
          remove: async () => {},
          revoke: async () => {},
        }),
      /Could not restore Fireworks credentials/,
    )

    // 4. Attention error during primary write skips restore entirely
    await assert.rejects(
      () =>
        saveFireworksCredential(SAMPLE_CREDENTIAL, {
          managed: async (_ids, operation) =>
            await operation(makeManagedCredentials('acct-1')),
          read: async () => {
            throw new CredentialKeychainPromptCoordinationError(true)
          },
          write: async () => {},
          remove: async () => {},
          revoke: async () => {},
        }),
      /Could not restore Fireworks credentials/,
    )
  })
})
