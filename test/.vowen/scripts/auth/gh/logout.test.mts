import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface LogoutMockState {
  calls: Array<readonly string[]>
  exitCode: number
}

const MOCK_KEY = Symbol.for('vowen.test.ghLogoutMocks')
const mockState: LogoutMockState = {
  calls: [],
  exitCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-logout-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghLogoutMocks')]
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
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/logout.mts')) {
      if (specifier === '../../gh/auth.mts') {
        return { shortCircuit: true, url: 'mock:gh-logout-auth' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { logoutOfGitHub } =
  await import('../../../../../.vowen/scripts/auth/gh/logout.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('logoutOfGitHub invokes gh auth main with logout and returns exit code', async () => {
  mockState.calls.length = 0
  mockState.exitCode = 0
  assert.equal(await logoutOfGitHub(), 0)
  assert.deepEqual(mockState.calls, [['logout']])

  mockState.calls.length = 0
  mockState.exitCode = 2
  assert.equal(await logoutOfGitHub(), 2)
  assert.deepEqual(mockState.calls, [['logout']])
})
