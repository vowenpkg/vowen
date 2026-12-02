import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'

const MOCK_KEY = Symbol.for('vowen.test.onePasswordReadinessMocks')

interface ReadinessMockState {
  safeEnv: Record<string, string | undefined> | undefined
  spawnCalls: Array<{
    command: string
    args: string[]
    options: Record<string, unknown>
  }>
  spawnResult: { status: number | null; error?: Error | undefined }
  withReadBehavior: 'passthrough' | 'throw-enoent' | 'throw-generic'
}

const mockState: ReadinessMockState = {
  safeEnv: { HOME: '/tmp/home', OP_OLD: 'stale' },
  spawnCalls: [],
  spawnResult: { status: 0 },
  withReadBehavior: 'passthrough',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordReadinessMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordReadinessMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    if (url === 'mock:request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordReadinessMocks')]
          export async function withOnePasswordRead(_account, _args, operation) {
            if (state.withReadBehavior === 'throw-enoent') {
              throw Object.assign(new Error('missing op'), { code: 'ENOENT' })
            }
            if (state.withReadBehavior === 'throw-generic') {
              throw 'unexpected'
            }
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/one-password/readiness.mts',
      )
    ) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:child-process' }
      }
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:safe-env' }
      }
      if (specifier === './request.mts') {
        return { shortCircuit: true, url: 'mock:request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { onePasswordReadinessFailure, probeOnePasswordReadiness } =
  await import('../../../../../.vowen/scripts/auth/one-password/readiness.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.safeEnv = { HOME: '/tmp/home', OP_OLD: 'stale' }
  mockState.spawnCalls = []
  mockState.spawnResult = { status: 0 }
  mockState.withReadBehavior = 'passthrough'
}

test('probeOnePasswordReadiness strips OP_* env vars, enables biometric unlock, and returns ready', async () => {
  resetMocks()
  const calls: Array<{
    command: string
    args: string[]
    env: Record<string, string | undefined>
  }> = []

  const result = await probeOnePasswordReadiness('my.1password.com', {
    env: {
      PATH: '/usr/bin',
      OP_SESSION_FOO: 'secret',
      op_custom: 'value',
      OP_BIOMETRIC_UNLOCK_ENABLED: 'false',
    },
    spawn: (command, args, options) => {
      calls.push({ command, args, env: options.env })
      return { status: 0 }
    },
  })

  assert.equal(result, 'ready')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.command, 'op')
  assert.deepEqual(calls[0]?.args, ['whoami', '--account', 'my.1password.com'])
  assert.deepEqual(calls[0]?.env, {
    PATH: '/usr/bin',
    OP_BIOMETRIC_UNLOCK_ENABLED: 'true',
  })
})

test('probeOnePasswordReadiness works with default runtime and undefined safeProcessEnv', async () => {
  resetMocks()
  mockState.safeEnv = undefined
  const result = await probeOnePasswordReadiness('acct-default')
  assert.equal(result, 'ready')
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    OP_BIOMETRIC_UNLOCK_ENABLED: 'true',
  })
})

test('probeOnePasswordReadiness handles spawn ENOENT, non-ENOENT errors, and non-zero status', async () => {
  resetMocks()
  const missingResult = await probeOnePasswordReadiness('acct', {
    env: {},
    spawn: () => ({
      status: null,
      error: Object.assign(new Error('not found'), { code: 'ENOENT' }),
    }),
  })
  assert.equal(missingResult, 'cli-unavailable')

  await assert.rejects(
    () =>
      probeOnePasswordReadiness('acct', {
        env: {},
        spawn: () => ({
          status: null,
          error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
        }),
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  await assert.rejects(
    () =>
      probeOnePasswordReadiness('acct', {
        env: {},
        spawn: () => ({ status: 1 }),
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})

test('probeOnePasswordReadiness handles thrown ENOENT and unexpected errors from request wrapper', async () => {
  resetMocks()
  mockState.withReadBehavior = 'throw-enoent'
  assert.equal(await probeOnePasswordReadiness('acct'), 'cli-unavailable')

  mockState.withReadBehavior = 'throw-generic'
  await assert.rejects(
    () => probeOnePasswordReadiness('acct'),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})

test('onePasswordReadinessFailure maps error codes to readiness states', () => {
  assert.equal(
    onePasswordReadinessFailure({ code: 'ENOENT' }),
    'cli-unavailable',
  )
  assert.equal(onePasswordReadinessFailure({ code: 'ETIMEDOUT' }), 'timed-out')
  assert.equal(
    onePasswordReadinessFailure({ code: 'EACCES' }),
    'authorization-required',
  )
  assert.equal(
    onePasswordReadinessFailure(new Error('boom')),
    'authorization-required',
  )
  assert.equal(onePasswordReadinessFailure(null), 'authorization-required')
  assert.equal(onePasswordReadinessFailure('fail'), 'authorization-required')
})
