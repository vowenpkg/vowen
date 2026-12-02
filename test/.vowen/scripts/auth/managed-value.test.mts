import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { CredentialAddress } from '../../../../.vowen/scripts/auth/types.mts'

interface ManagedMockState {
  clearCalls: number
  promptCalls: number
  readValue: string | undefined
  readCalls: CredentialAddress[]
  writeCalls: Array<CredentialAddress & { value: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.authManagedValueMocks')
const mockState: ManagedMockState = {
  clearCalls: 0,
  promptCalls: 0,
  readValue: undefined,
  readCalls: [],
  writeCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-managed-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authManagedValueMocks')]
          export function clearCache() {
            state.clearCalls += 1
          }
          export async function readSecret(address) {
            state.readCalls.push(address)
            return state.readValue
          }
          export async function writeSecret(entry) {
            state.writeCalls.push(entry)
            state.readValue = entry.value
          }
        `,
      }
    }
    if (url === 'mock:auth-managed-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authManagedValueMocks')]
          export async function withCredentialKeychainPrompt(operation) {
            state.promptCalls += 1
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/managed-value.mts')) {
      if (specifier === './keychain/store.mts') {
        return { shortCircuit: true, url: 'mock:auth-managed-store' }
      }
      if (specifier === './keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:auth-managed-prompt' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { persistManagedCredentialValue } =
  await import('../../../../.vowen/scripts/auth/managed-value.mts')

test.after(() => {
  hooks.deregister()
})

function resetMockState(): void {
  mockState.clearCalls = 0
  mockState.promptCalls = 0
  mockState.readValue = undefined
  mockState.readCalls = []
  mockState.writeCalls = []
}

test('persistManagedCredentialValue skips write when existing read matches value', async () => {
  resetMockState()
  const address = { service: 'vowen-svc', account: 'acct-1' }
  let writes = 0
  let clears = 0

  await persistManagedCredentialValue(address, 'same-token', {
    clear: () => {
      clears += 1
    },
    read: async () => 'same-token',
    write: async () => {
      writes += 1
    },
  })

  assert.equal(mockState.promptCalls, 1)
  assert.equal(clears, 1)
  assert.equal(writes, 0)
})

test('persistManagedCredentialValue writes and confirms readback with injected and default options', async () => {
  resetMockState()
  const address = { service: 'vowen-svc', account: 'acct-2' }
  let stored: string | undefined
  let clears = 0

  await persistManagedCredentialValue(address, 'new-token', {
    clear: () => {
      clears += 1
    },
    read: async () => stored,
    write: async entry => {
      stored = entry.value
    },
  })

  assert.equal(clears, 2)
  assert.equal(stored, 'new-token')

  resetMockState()
  await persistManagedCredentialValue(address, 'default-token')
  assert.equal(mockState.clearCalls, 2)
  assert.equal(mockState.readCalls.length, 2)
  assert.equal(mockState.writeCalls.length, 1)
  assert.deepEqual(mockState.writeCalls[0], {
    service: 'vowen-svc',
    account: 'acct-2',
    value: 'default-token',
  })
})

test('persistManagedCredentialValue throws when readback does not confirm written value', async () => {
  resetMockState()
  const address = { service: 'vowen-svc', account: 'acct-3' }

  await assert.rejects(
    () =>
      persistManagedCredentialValue(address, 'expected-token', {
        clear: () => undefined,
        read: async () => 'stale-token',
        write: async () => undefined,
      }),
    /Credential storage did not confirm the new value/,
  )
})
