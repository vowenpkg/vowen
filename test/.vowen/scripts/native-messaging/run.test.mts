import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RunMockState {
  runHostCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.nativeMessagingRunMocks')

const mockState: RunMockState = {
  runHostCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:run-host') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingRunMocks')]
          export async function runHost() {
            state.runHostCalls += 1
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/native-messaging/run.mts') &&
      specifier === './host.mts'
    ) {
      return { shortCircuit: true, url: 'mock:run-host' }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('run entrypoint invokes runHost on import', async () => {
  await import('../../../../.vowen/scripts/native-messaging/run.mts')
  assert.equal(mockState.runHostCalls, 1)
})
