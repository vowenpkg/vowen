import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.keychainPromptMocks')

interface PromptMockState {
  calls: Array<{ key: string | undefined }>
}

const mockState: PromptMockState = {
  calls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:keychain-prompt-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.keychainPromptMocks')]
          export async function coordinateCredentialKeychainOperation(key, operation) {
            state.calls.push({ key })
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/keychain-prompt.mts') &&
      specifier === './keychain/prompt/client.mts'
    ) {
      return { shortCircuit: true, url: 'mock:keychain-prompt-client' }
    }
    return nextResolve(specifier, context)
  },
})

const { withCredentialKeychainPrompt, withCredentialKeychainRead } =
  await import('../../../../.vowen/scripts/auth/keychain-prompt.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function withPlatform(
  platform: NodeJS.Platform,
  run: () => Promise<void>,
): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  return run().finally(() => {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  })
}

test('runs operations directly on non-darwin platforms without coordinator', async () => {
  mockState.calls.length = 0
  await withPlatform('linux', async () => {
    const promptResult = await withCredentialKeychainPrompt(
      async () => 'prompt-ok',
    )
    const readResult = await withCredentialKeychainRead(
      'key-1',
      async () => 'read-ok',
    )

    assert.equal(promptResult, 'prompt-ok')
    assert.equal(readResult, 'read-ok')
    assert.equal(mockState.calls.length, 0)
  })
})

test('coordinates top-level operations on darwin and reuses active context for nested calls', async () => {
  mockState.calls.length = 0
  await withPlatform('darwin', async () => {
    const promptResult = await withCredentialKeychainPrompt(async () => {
      const nestedRead = await withCredentialKeychainRead(
        'nested-key',
        async () => 'nested-read',
      )
      const nestedPrompt = await withCredentialKeychainPrompt(
        async () => 'nested-prompt',
      )
      return `${nestedRead}:${nestedPrompt}`
    })

    assert.equal(promptResult, 'nested-read:nested-prompt')
    assert.deepEqual(mockState.calls, [{ key: undefined }])

    const readResult = await withCredentialKeychainRead(
      'outer-key',
      async () => 'outer-read',
    )
    assert.equal(readResult, 'outer-read')
    assert.deepEqual(mockState.calls, [
      { key: undefined },
      { key: 'outer-key' },
    ])
  })
})
