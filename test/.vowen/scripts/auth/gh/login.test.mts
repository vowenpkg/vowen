import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface LoginMockState {
  calls: Array<readonly string[]>
  exitCode: number
}

const MOCK_KEY = Symbol.for('vowen.test.ghLoginMocks')
const mockState: LoginMockState = {
  calls: [],
  exitCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-login-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghLoginMocks')]
          export async function main(args) {
            state.calls.push(args)
            return state.exitCode
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/login.mts')) {
      if (specifier === '../../gh/auth.mts') {
        return { shortCircuit: true, url: 'mock:gh-login-auth' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { loginToGitHub } =
  await import('../../../../../.vowen/scripts/auth/gh/login.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('loginToGitHub invokes gh auth main with login and returns exit code', async () => {
  mockState.calls.length = 0
  mockState.exitCode = 0
  assert.equal(await loginToGitHub(), 0)
  assert.deepEqual(mockState.calls, [['login']])

  mockState.calls.length = 0
  mockState.exitCode = 1
  assert.equal(await loginToGitHub(), 1)
  assert.deepEqual(mockState.calls, [['login']])
})
