import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'
import type { CredentialOtpBinding } from '../../../../../.vowen/scripts/auth/otp/bindings.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'

interface SpawnSyncResult {
  error?: unknown
  status: number | null
  stdout: unknown
}

interface BindingsMockState {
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
  }>
  withOnePasswordReadImpl: <T>(
    account: string,
    args: readonly string[],
    operation: () => T | Promise<T>,
  ) => Promise<T>
}

const MOCK_KEY = Symbol.for('vowen.test.authOtpBindingsMocks')

const mockState: BindingsMockState = {
  spawnSyncCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '123456\n' }),
  withOnePasswordReadCalls: [],
  withOnePasswordReadImpl: async (_account, _args, operation) =>
    await operation(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:bindings-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpBindingsMocks')]
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:bindings-op-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authOtpBindingsMocks')]
          export async function withOnePasswordRead(account, args, operation) {
            state.withOnePasswordReadCalls.push({ account, args })
            return await state.withOnePasswordReadImpl(account, args, operation)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/otp/bindings.mts')) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:bindings-child-process' }
      }
      if (specifier === '../one-password/request.mts') {
        return { shortCircuit: true, url: 'mock:bindings-op-request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  readCredentialOtpBinding,
  readCredentialOtpCode,
  writeCredentialOtpBinding,
} = await import('../../../../../.vowen/scripts/auth/otp/bindings.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '123456\n' })
  mockState.withOnePasswordReadCalls.length = 0
  mockState.withOnePasswordReadImpl = async (_account, _args, operation) =>
    await operation()
}

function setupTempStateDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-otp-bindings-test-'))
  setPath('socket-state-dir', dir)
  t.after(() => {
    clearPath('socket-state-dir')
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeBinding(
  overrides: Partial<CredentialOtpBinding> = {},
): CredentialOtpBinding {
  return {
    accountId: 'acc-1',
    fieldId: 'otp-field-1',
    itemId: 'item-1',
    provider: 'github',
    realm: 'https://github.com',
    subject: 'octocat',
    vaultId: 'vault-1',
    ...overrides,
  }
}

test('readCredentialOtpBinding returns undefined when store file does not exist', async t => {
  setupTempStateDir(t)
  const binding = await readCredentialOtpBinding({
    provider: 'github',
    realm: 'https://github.com',
    subject: 'octocat',
  })
  assert.equal(binding, undefined)
})

test('writeCredentialOtpBinding creates store, updates existing identity, and preserves others', async t => {
  const dir = setupTempStateDir(t)
  const first = makeBinding()
  const second = makeBinding({
    itemId: 'item-2',
    provider: 'npm',
    realm: 'https://registry.npmjs.org',
    subject: 'vowen-bot',
  })
  const updatedFirst = makeBinding({
    fieldId: 'otp-field-updated',
    itemId: 'item-updated',
  })

  await writeCredentialOtpBinding(first)
  await writeCredentialOtpBinding(second)
  await writeCredentialOtpBinding(updatedFirst)

  const foundFirst = await readCredentialOtpBinding({
    provider: 'github',
    realm: 'https://github.com',
    subject: 'octocat',
  })
  assert.deepEqual(foundFirst, updatedFirst)

  const foundSecond = await readCredentialOtpBinding({
    provider: 'npm',
    realm: 'https://registry.npmjs.org',
    subject: 'vowen-bot',
  })
  assert.deepEqual(foundSecond, second)

  // Match checks all three identity fields: provider, realm, subject.
  assert.equal(
    await readCredentialOtpBinding({
      provider: 'other',
      realm: 'https://github.com',
      subject: 'octocat',
    }),
    undefined,
  )
  assert.equal(
    await readCredentialOtpBinding({
      provider: 'github',
      realm: 'https://other.example',
      subject: 'octocat',
    }),
    undefined,
  )
  assert.equal(
    await readCredentialOtpBinding({
      provider: 'github',
      realm: 'https://github.com',
      subject: 'other-user',
    }),
    undefined,
  )

  const raw = JSON.parse(
    readFileSync(path.join(dir, 'credentials', 'otp-bindings.json'), 'utf8'),
  ) as { bindings: CredentialOtpBinding[]; schemaVersion: number }
  assert.equal(raw.schemaVersion, 1)
  assert.equal(raw.bindings.length, 2)
})

test('writeCredentialOtpBinding rejects invalid binding metadata', async t => {
  setupTempStateDir(t)

  const invalidBindings: unknown[] = [
    null,
    'not-an-object',
    ['array'],
    { provider: 'github' },
    { ...makeBinding(), extra: 'key' },
    makeBinding({ provider: '' }),
    makeBinding({ realm: 'a'.repeat(513) }),
    makeBinding({ subject: 'bad\u0000subject' }),
    makeBinding({ accountId: 'bad\u007faccount' }),
    makeBinding({ vaultId: 123 as unknown as string }),
    makeBinding({ itemId: 'bad\nitem' }),
    makeBinding({ fieldId: '' }),
  ]

  for (const invalid of invalidBindings) {
    await assert.rejects(
      () => writeCredentialOtpBinding(invalid as CredentialOtpBinding),
      { message: '1Password OTP binding metadata is invalid.' },
    )
  }
})

test('readCredentialOtpBinding rejects invalid or duplicate store contents', async t => {
  const dir = setupTempStateDir(t)
  const credDir = path.join(dir, 'credentials')
  mkdirSync(credDir, { mode: 0o700, recursive: true })
  const storePath = path.join(credDir, 'otp-bindings.json')

  const invalidStores: unknown[] = [
    null,
    'string',
    [],
    { schemaVersion: 1 },
    { bindings: [], extra: 1, schemaVersion: 1 },
    { bindings: [], schemaVersion: 2 },
    { bindings: 'not-array', schemaVersion: 1 },
  ]
  for (const store of invalidStores) {
    writeFileSync(storePath, JSON.stringify(store), { mode: 0o600 })
    await assert.rejects(
      () =>
        readCredentialOtpBinding({
          provider: 'github',
          realm: 'https://github.com',
          subject: 'octocat',
        }),
      { message: '1Password OTP binding store is invalid.' },
    )
  }

  writeFileSync(
    storePath,
    JSON.stringify({
      bindings: [makeBinding(), makeBinding({ itemId: 'item-other' })],
      schemaVersion: 1,
    }),
    { mode: 0o600 },
  )
  await assert.rejects(
    () =>
      readCredentialOtpBinding({
        provider: 'github',
        realm: 'https://github.com',
        subject: 'octocat',
      }),
    { message: '1Password OTP binding store contains duplicates.' },
  )
})

test('readCredentialOtpCode returns 6-digit trimmed OTP and undefined for non-6-digit output', async () => {
  resetMocks()
  const binding = makeBinding()

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: ' 654321 \n' })
  assert.equal(await readCredentialOtpCode(binding), '654321')
  assert.deepEqual(mockState.withOnePasswordReadCalls, [
    {
      account: 'acc-1',
      args: [
        'item',
        'get',
        'item-1',
        '--vault',
        'vault-1',
        '--account',
        'acc-1',
        '--otp',
      ],
    },
  ])
  assert.equal(mockState.spawnSyncCalls[0]?.command, 'op')
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options, {
    encoding: 'utf8',
    stdio: 'pipe',
    stdioString: true,
    timeout: 5000,
  })

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '12345' })
  assert.equal(await readCredentialOtpCode(binding), undefined)

  mockState.spawnSyncImpl = () => ({ status: 0, stdout: null })
  assert.equal(await readCredentialOtpCode(binding), undefined)
})

test('readCredentialOtpCode maps spawn and wrapper failures to CredentialOperationError', async () => {
  resetMocks()
  const binding = makeBinding()

  // Result error with ETIMEDOUT
  mockState.spawnSyncImpl = () => ({
    error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
    status: null,
    stdout: '',
  })
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-zero status (with non-ETIMEDOUT error and without error)
  mockState.spawnSyncImpl = () => ({
    error: new Error('not a timeout'),
    status: 1,
    stdout: '',
  })
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // spawnSync throws ETIMEDOUT directly (inner catch)
  mockState.spawnSyncImpl = () => {
    throw Object.assign(new Error('sync timeout'), { code: 'ETIMEDOUT' })
  }
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // spawnSync throws generic error (inner catch -> source-command-failed)
  mockState.spawnSyncImpl = () => {
    throw new Error('spawn crashed')
  }
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )

  // withOnePasswordRead rejects with ETIMEDOUT (outer catch)
  mockState.withOnePasswordReadImpl = async () => {
    throw Object.assign(new Error('wrapper timeout'), { code: 'ETIMEDOUT' })
  }
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // withOnePasswordRead rejects with CredentialOperationError (outer catch passthrough)
  mockState.withOnePasswordReadImpl = async () => {
    throw new CredentialOperationError('keychain-write-failed')
  }
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'keychain-write-failed',
  )

  // withOnePasswordRead rejects with non-object primitive (outer catch + errorCode null/primitive)
  mockState.withOnePasswordReadImpl = async () => {
    throw null
  }
  await assert.rejects(
    () => readCredentialOtpCode(binding),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )
})
