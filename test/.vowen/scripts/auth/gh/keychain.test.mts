import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface KeychainMockState {
  entries: Array<{ service: string; account: string; value: string }>
  shouldFail: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.ghKeychainMocks')
const mockState: KeychainMockState = {
  entries: [],
  shouldFail: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghKeychainMocks')]
          export async function writeSecret(entry) {
            state.entries.push(entry)
            if (state.shouldFail) {
              throw new Error('keychain locked')
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/keychain.mts')) {
      if (specifier === '../keychain/store.mts') {
        return { shortCircuit: true, url: 'mock:gh-keychain-store' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { writeGhKeychainCredential } =
  await import('../../../../../.vowen/scripts/auth/gh/keychain.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('writeGhKeychainCredential delegates to writeSecret on success', async () => {
  mockState.entries.length = 0
  mockState.shouldFail = false

  const entry = {
    service: 'vowen-security',
    account: 'GH_TOKEN',
    value: 'ghp_example_secret_123456',
  }
  await writeGhKeychainCredential(entry)
  assert.deepEqual(mockState.entries, [entry])
})

test('writeGhKeychainCredential wraps writeSecret failures with actionable guidance', async () => {
  mockState.entries.length = 0
  mockState.shouldFail = true

  await assert.rejects(
    () =>
      writeGhKeychainCredential({
        service: 'vowen-security',
        account: 'GH_TOKEN',
        value: 'ghp_example_secret_123456',
      }),
    /GitHub credential storage failed\. Where: shared keychain store\. Saw a failed write\. Fix: unlock the Keychain and retry capture\./,
  )
})
