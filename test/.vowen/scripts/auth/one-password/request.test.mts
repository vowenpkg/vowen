import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'
import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'

const MOCK_KEY = Symbol.for('vowen.test.onePasswordRequestMocks')

interface RequestMockState {
  keychainCalls: Array<string | undefined>
  keychainHandler: <T>(key: string, operation: () => Promise<T>) => Promise<T>
  safeEnv: Record<string, string | undefined> | undefined
}

const mockState: RequestMockState = {
  keychainCalls: [],
  keychainHandler: async (_key, operation) => await operation(),
  safeEnv: { HOME: '/tmp/home' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:keychain-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordRequestMocks')]
          export async function withCredentialKeychainRead(key, operation) {
            state.keychainCalls.push(key)
            return await state.keychainHandler(key, operation)
          }
        `,
      }
    }
    if (url === 'mock:safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordRequestMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/one-password/request.mts',
      )
    ) {
      if (specifier === '../keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:keychain-prompt' }
      }
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:safe-env' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { withOnePasswordRead } =
  await import('../../../../../.vowen/scripts/auth/one-password/request.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.keychainCalls = []
  mockState.keychainHandler = async (_key, operation) => await operation()
  mockState.safeEnv = { HOME: '/tmp/home' }
}

test('withOnePasswordRead deduplicates concurrent identical requests and clears on completion', async () => {
  resetMocks()
  let invocations = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })

  const first = withOnePasswordRead(
    'acct-1',
    ['read', 'op://v/i/f'],
    async () => {
      invocations += 1
      await gate
      return 'secret-value'
    },
    {
      env: {
        Z_IGNORED: 'ignored',
        OP_SESSION_A: '1',
        HOME: '/tmp/a',
        ONE_PASSWORD_ACCOUNT: 'acct-1',
        XDG_CONFIG_HOME: '/tmp/xdg',
      },
      resultKind: 'text',
    },
  )

  const second = withOnePasswordRead(
    'acct-1',
    ['read', 'op://v/i/f'],
    () => {
      invocations += 1
      return 'should-not-run'
    },
    {
      env: {
        XDG_CONFIG_HOME: '/tmp/xdg',
        ONE_PASSWORD_ACCOUNT: 'acct-1',
        HOME: '/tmp/a',
        OP_SESSION_A: '1',
        DIFFERENT_IGNORED: '2',
      },
    },
  )

  release()
  assert.deepEqual(await Promise.all([first, second]), [
    'secret-value',
    'secret-value',
  ])
  assert.equal(invocations, 1)
  assert.equal(mockState.keychainCalls.length, 1)

  const third = await withOnePasswordRead(
    'acct-1',
    ['read', 'op://v/i/f'],
    () => {
      invocations += 1
      return 'fresh-value'
    },
  )
  assert.equal(third, 'fresh-value')
  assert.equal(invocations, 2)
})

test('withOnePasswordRead handles undefined safeProcessEnv fallback', async () => {
  resetMocks()
  mockState.safeEnv = undefined
  const value = await withOnePasswordRead('', ['account', 'list'], () => 'ok')
  assert.equal(value, 'ok')
})

test('withOnePasswordRead normalizes error kinds', async () => {
  resetMocks()

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['a'], () => {
        throw new CredentialKeychainReadError('cancelled', 128)
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['b'], () => {
        throw Object.assign(new Error('attention'), {
          code: 'ERR_CREDENTIAL_KEYCHAIN_ATTENTION',
        })
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['c'], () => {
        throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['d'], () => {
        throw new CredentialOperationError('source-timeout')
      }),
    err =>
      err instanceof CredentialOperationError && err.code === 'source-timeout',
  )

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['e'], () => {
        throw new Error('generic failure')
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  await assert.rejects(
    () =>
      withOnePasswordRead('acct', ['f'], () => {
        throw null
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})

test('withOnePasswordRead serializes non-darwin reads and fails queued siblings on epoch bump', async t => {
  resetMocks()
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  )
  Object.defineProperty(process, 'platform', {
    value: 'linux',
    configurable: true,
  })
  t.after(() => {
    if (originalDescriptor) {
      Object.defineProperty(process, 'platform', originalDescriptor)
    }
  })

  const order: string[] = []
  let releaseFirst!: () => void
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve
  })

  const p1 = withOnePasswordRead('acct', ['linux-1'], async () => {
    order.push('start-1')
    await firstGate
    order.push('end-1')
    return 'one'
  })
  const p2 = withOnePasswordRead('acct', ['linux-2'], () => {
    order.push('run-2')
    return 'two'
  })

  releaseFirst()
  assert.deepEqual(await Promise.all([p1, p2]), ['one', 'two'])
  assert.deepEqual(order, ['start-1', 'end-1', 'run-2'])

  let releaseFailing!: () => void
  const failingGate = new Promise<void>(resolve => {
    releaseFailing = resolve
  })
  let thirdRan = false

  const failing = withOnePasswordRead('acct', ['linux-fail'], async () => {
    await failingGate
    throw new CredentialOperationError('source-command-failed')
  })
  const queued = withOnePasswordRead('acct', ['linux-queued'], () => {
    thirdRan = true
    return 'should-skip'
  })

  releaseFailing()

  await assert.rejects(
    () => failing,
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )
  await assert.rejects(
    () => queued,
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
  assert.equal(thirdRan, false)

  const recovered = await withOnePasswordRead(
    'acct',
    ['linux-recover'],
    () => 'recovered',
  )
  assert.equal(recovered, 'recovered')
})
