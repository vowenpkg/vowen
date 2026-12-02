import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RememberCall {
  account: string | undefined
  browserAccount: string | undefined
  browserId: string | undefined
  browserTaskFinished: boolean
  browserTaskStarted: boolean
  verified: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.npmAuthSelectionMocks')

const mockState: {
  calls: RememberCall[]
  impl: (config: RememberCall) => Promise<boolean>
} = {
  calls: [],
  impl: async () => true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:npm-browser-selection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthSelectionMocks')]
          export async function rememberVerifiedNpmBrowserSelection(config) {
            state.calls.push(config)
            return await state.impl(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/npm/auth/selection.mts') &&
      specifier === '../browser/selection.mts'
    ) {
      return { shortCircuit: true, url: 'mock:npm-browser-selection' }
    }
    return nextResolve(specifier, context)
  },
})

const { saveExplicitNpmBrowserSelection } =
  await import('../../../../../.vowen/scripts/npm/auth/selection.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('saveExplicitNpmBrowserSelection delegates verified config to browser selection persistence', async () => {
  mockState.calls.length = 0
  mockState.impl = async () => true

  const verifiedConfig: RememberCall = {
    account: 'vowen-bot',
    browserAccount: 'vowen-bot',
    browserId: 'chrome-profile-1',
    browserTaskFinished: true,
    browserTaskStarted: true,
    verified: true,
  }

  const result = await saveExplicitNpmBrowserSelection(verifiedConfig)
  assert.equal(result, undefined)
  assert.deepEqual(mockState.calls, [verifiedConfig])
})

test('saveExplicitNpmBrowserSelection forwards unverified config and propagates rejections', async () => {
  mockState.calls.length = 0
  mockState.impl = async () => false

  const unverifiedConfig: RememberCall = {
    account: undefined,
    browserAccount: 'other',
    browserId: undefined,
    browserTaskFinished: false,
    browserTaskStarted: true,
    verified: false,
  }

  await saveExplicitNpmBrowserSelection(unverifiedConfig)
  assert.deepEqual(mockState.calls, [unverifiedConfig])

  mockState.impl = async () => {
    throw new Error('persist failure')
  }
  await assert.rejects(
    () => saveExplicitNpmBrowserSelection(unverifiedConfig),
    /persist failure/u,
  )
})
