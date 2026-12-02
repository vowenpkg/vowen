import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'
import type { CredentialOtpBinding } from '../../../../../.vowen/scripts/auth/otp/bindings.mts'

interface SpawnSyncResult {
  error?: unknown
  status: number | null
  stdout: unknown
}

interface DiscoveryMockState {
  onePasswordAccountArgsImpl: () => Promise<string[]>
  probeOnePasswordReadinessImpl: (account: string) => Promise<string>
  spawnSyncCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnSyncResult
  withOnePasswordReadCalls: Array<{
    account: string
    args: readonly string[]
    options: unknown
  }>
  withOnePasswordReadImpl: <T>(
    account: string,
    args: readonly string[],
    operation: () => T | Promise<T>,
    options?: unknown,
  ) => Promise<T>
}

const MOCK_KEY = Symbol.for('vowen.test.authOtpDiscoveryMocks')

const mockState: DiscoveryMockState = {
  onePasswordAccountArgsImpl: async () => ['--account', 'socket.1password.com'],
  probeOnePasswordReadinessImpl: async () => 'ready',
  spawnSyncCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '[]' }),
  withOnePasswordReadCalls: [],
  withOnePasswordReadImpl: async (_account, _args, operation) =>
    await operation(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:discovery-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpDiscoveryMocks')]
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:discovery-op-discover') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpDiscoveryMocks')]
          export async function onePasswordAccountArgs() {
            return await state.onePasswordAccountArgsImpl()
          }
        `,
      }
    }
    if (url === 'mock:discovery-op-readiness') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpDiscoveryMocks')]
          export async function probeOnePasswordReadiness(account) {
            return await state.probeOnePasswordReadinessImpl(account)
          }
        `,
      }
    }
    if (url === 'mock:discovery-op-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpDiscoveryMocks')]
          export async function withOnePasswordRead(account, args, operation, options) {
            state.withOnePasswordReadCalls.push({ account, args, options })
            return await state.withOnePasswordReadImpl(account, args, operation, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/otp/discovery.mts')) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:discovery-child-process' }
      }
      if (specifier === '../one-password/discover.mts') {
        return { shortCircuit: true, url: 'mock:discovery-op-discover' }
      }
      if (specifier === '../one-password/readiness.mts') {
        return { shortCircuit: true, url: 'mock:discovery-op-readiness' }
      }
      if (specifier === '../one-password/request.mts') {
        return { shortCircuit: true, url: 'mock:discovery-op-request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { discoverCredentialOtpBinding, verifyCredentialOtpBinding } =
  await import('../../../../../.vowen/scripts/auth/otp/discovery.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.onePasswordAccountArgsImpl = async () => [
    '--account',
    'socket.1password.com',
  ]
  mockState.probeOnePasswordReadinessImpl = async () => 'ready'
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '[]' })
  mockState.withOnePasswordReadCalls.length = 0
  mockState.withOnePasswordReadImpl = async (_account, _args, operation) =>
    await operation()
}

const IDENTITY = {
  provider: 'github',
  realm: 'https://github.com',
  subject: 'octocat',
} as const

function makeLoginItem(overrides: Record<string, unknown> = {}) {
  return {
    additional_information: 'octocat',
    fields: [
      { id: 'user-field', purpose: 'USERNAME', value: 'octocat' },
      { id: 'otp-field', type: 'OTP' },
    ],
    id: 'item-1',
    urls: [{ href: 'https://github.com/login' }],
    vault: { id: 'vault-1' },
    ...overrides,
  }
}

test('discoverCredentialOtpBinding returns undefined when account args, account list, readiness, or listed payload are missing/invalid', async () => {
  resetMocks()

  // Missing account args
  mockState.onePasswordAccountArgsImpl = async () => []
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)

  // Account list is not an array
  mockState.onePasswordAccountArgsImpl = async () => [
    '--account',
    'socket.1password.com',
  ]
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '{}' })
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)

  // Account list has non-matching account
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: JSON.stringify([
      null,
      { account_uuid: 'other', url: 'personal.1password.com' },
      { account_uuid: 'other', url: 'socket.1password.com' },
    ]),
  })
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)

  // Readiness not ready
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
  })
  mockState.probeOnePasswordReadinessImpl = async () => 'authorization-required'
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)

  // Listed items is not an array
  mockState.probeOnePasswordReadinessImpl = async () => 'ready'
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    return { status: 0, stdout: '{"not":"array"}' }
  }
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)
})

test('discoverCredentialOtpBinding returns undefined when more than 5 candidates match', async () => {
  resetMocks()
  const tooMany = Array.from({ length: 6 }, (_, index) => ({
    additional_information: 'octocat',
    id: `item-${index}`,
    urls: [{ href: 'https://github.com/settings' }],
  }))
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    return { status: 0, stdout: JSON.stringify(tooMany) }
  }
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)
})

test('discoverCredentialOtpBinding selects single exact match and ignores invalid candidates/fields', async () => {
  resetMocks()
  mockState.onePasswordAccountArgsImpl = async () => [
    '--account',
    'uuid-socket-123',
  ]
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([
          { account_uuid: 'uuid-socket-123', url: 'socket.1password.com' },
        ]),
      }
    }
    if (args[0] === 'item' && args[1] === 'list') {
      return {
        status: 0,
        stdout: JSON.stringify([
          'not-an-object',
          { additional_information: 'other', id: 'skip-subject' },
          {
            additional_information: 'octocat',
            id: 'skip-bad-url',
            urls: [null, { href: 42 }, { href: 'not a valid url' }],
          },
          {
            additional_information: 'octocat',
            id: 'skip-no-urls',
          },
          {
            additional_information: 'octocat',
            id: 'item-incomplete',
            urls: [{ href: 'https://github.com' }],
          },
          {
            additional_information: 'octocat',
            id: 'item-valid',
            urls: [{ href: 'https://github.com/login' }],
          },
        ]),
      }
    }
    if (
      args[0] === 'item' &&
      args[1] === 'get' &&
      args[2] === 'item-incomplete'
    ) {
      return {
        status: 0,
        stdout: JSON.stringify(
          makeLoginItem({
            fields: 'not-array',
            id: 'item-incomplete',
          }),
        ),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify(makeLoginItem({ id: 'item-valid' })),
    }
  }

  const binding = await discoverCredentialOtpBinding(IDENTITY)
  assert.deepEqual(binding, {
    accountId: 'uuid-socket-123',
    fieldId: 'otp-field',
    itemId: 'item-valid',
    provider: 'github',
    realm: 'https://github.com',
    subject: 'octocat',
    vaultId: 'vault-1',
  })
})

test('discoverCredentialOtpBinding returns undefined on ambiguous matches or invalid item shapes', async () => {
  resetMocks()

  // Two matching items -> ambiguous -> undefined
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    if (args[0] === 'item' && args[1] === 'list') {
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            additional_information: 'octocat',
            id: 'item-a',
            urls: [{ href: 'https://github.com' }],
          },
          {
            additional_information: 'octocat',
            id: 'item-b',
            urls: [{ href: 'https://github.com' }],
          },
        ]),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify(makeLoginItem({ id: args[2] })),
    }
  }
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)

  // Candidate resolves to non-matching details (wrong username / non-string field id / non-string vault id)
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    if (args[0] === 'item' && args[1] === 'list') {
      return {
        status: 0,
        stdout: JSON.stringify([
          {
            additional_information: 'octocat',
            id: 'item-bad-user',
            urls: [{ href: 'https://github.com' }],
          },
          {
            additional_information: 'octocat',
            id: 'item-bad-otp',
            urls: [{ href: 'https://github.com' }],
          },
          {
            additional_information: 'octocat',
            id: 'item-bad-vault',
            urls: [{ href: 'https://github.com' }],
          },
          {
            additional_information: 'octocat',
            id: 'item-non-object',
            urls: [{ href: 'https://github.com' }],
          },
        ]),
      }
    }
    if (args[2] === 'item-bad-user') {
      return {
        status: 0,
        stdout: JSON.stringify(
          makeLoginItem({
            fields: [
              { id: 'u1', purpose: 'USERNAME', value: 'wrong-user' },
              { id: 'otp', type: 'OTP' },
            ],
            id: 'item-bad-user',
          }),
        ),
      }
    }
    if (args[2] === 'item-bad-otp') {
      return {
        status: 0,
        stdout: JSON.stringify(
          makeLoginItem({
            fields: [
              { id: 'u1', purpose: 'USERNAME', value: 'octocat' },
              { id: 123, type: 'OTP' },
            ],
            id: 'item-bad-otp',
          }),
        ),
      }
    }
    if (args[2] === 'item-bad-vault') {
      return {
        status: 0,
        stdout: JSON.stringify(
          makeLoginItem({
            id: 'item-bad-vault',
            vault: { id: 99 },
          }),
        ),
      }
    }
    return { status: 0, stdout: 'null' }
  }
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)
})

test('verifyCredentialOtpBinding checks account, readiness, and exact binding match', async () => {
  resetMocks()
  const binding: CredentialOtpBinding = {
    accountId: 'socket.1password.com',
    fieldId: 'otp-field',
    itemId: 'item-1',
    provider: 'github',
    realm: 'https://github.com',
    subject: 'octocat',
    vaultId: 'vault-1',
  }

  // Account check fails
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '[]' })
  assert.equal(await verifyCredentialOtpBinding(binding), false)

  // Readiness check fails
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
  })
  mockState.probeOnePasswordReadinessImpl = async () => 'timed-out'
  assert.equal(await verifyCredentialOtpBinding(binding), false)

  // Item get returns non-object
  mockState.probeOnePasswordReadinessImpl = async () => 'ready'
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    return { status: 0, stdout: '[]' }
  }
  assert.equal(await verifyCredentialOtpBinding(binding), false)

  // Item get returns mismatched fieldId
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify(
        makeLoginItem({
          fields: [
            { id: 'u1', purpose: 'USERNAME', value: 'octocat' },
            { id: 'different-otp-field', type: 'OTP' },
          ],
        }),
      ),
    }
  }
  assert.equal(await verifyCredentialOtpBinding(binding), false)

  // Exact match returns true
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([{ url: 'socket.1password.com' }]),
      }
    }
    return { status: 0, stdout: JSON.stringify(makeLoginItem()) }
  }
  assert.equal(await verifyCredentialOtpBinding(binding), true)
})

test('otpDiscoveryJson handles timeouts, spawn failures, bad JSON, and wrapper errors', async t => {
  resetMocks()

  // Deadline already expired (timeout <= 0)
  let nowTick = 0
  t.mock.method(Date, 'now', () => {
    nowTick += 1
    return nowTick === 1 ? 1000 : 20_000
  })
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
  t.mock.restoreAll()

  // Trailing --account arg without value falls back to '' account
  mockState.onePasswordAccountArgsImpl = async () => ['--flag', '--account']
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify([
          { account_uuid: '--account', url: 'socket.1password.com' },
        ]),
      }
    }
    return { status: 0, stdout: '[]' }
  }
  assert.equal(await discoverCredentialOtpBinding(IDENTITY), undefined)
  assert.equal(mockState.withOnePasswordReadCalls[1]?.account, '')

  resetMocks()

  // spawnSync result.error === ETIMEDOUT
  mockState.spawnSyncImpl = () => ({
    error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    status: null,
    stdout: '',
  })
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // spawnSync non-zero status
  mockState.spawnSyncImpl = () => ({
    error: new Error('not timeout'),
    status: 1,
    stdout: '',
  })
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Invalid JSON output
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: '{bad-json',
  })
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // spawnSync throws ETIMEDOUT directly (inner catch)
  mockState.spawnSyncImpl = () => {
    throw Object.assign(new Error('sync timeout'), { code: 'ETIMEDOUT' })
  }
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // spawnSync throws null (inner catch + errorCode null branch)
  mockState.spawnSyncImpl = () => {
    throw null
  }
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // withOnePasswordRead rejects with non-CredentialOperationError (outer catch)
  mockState.withOnePasswordReadImpl = async () => {
    throw new Error('wrapper error')
  }
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // withOnePasswordRead rejects with CredentialOperationError (outer catch passthrough)
  mockState.withOnePasswordReadImpl = async () => {
    throw new CredentialOperationError('source-command-failed')
  }
  await assert.rejects(
    () => discoverCredentialOtpBinding(IDENTITY),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )
})
