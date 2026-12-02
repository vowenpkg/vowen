import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { CredentialOperationError } from '../../../../.vowen/scripts/auth/operation-error.mts'

const MOCK_KEY = Symbol.for('vowen.test.onePasswordMocks')

interface SpawnResponse {
  status: number | null
  stdout?: string | undefined
  error?: Error | undefined
}

interface OnePasswordMockState {
  accountArgs: string[]
  discoveredItems: Array<{
    id: string
    title: string
    vault: string
    category: string
    tags: string[]
  }>
  fieldNames: string[]
  lastDiscoverOptions: Record<string, unknown> | undefined
  spawnCalls: Array<{
    command: string
    args: string[]
    options: Record<string, unknown> | undefined
  }>
  spawnHandler: (
    command: string,
    args: string[],
    options?: Record<string, unknown>,
  ) => SpawnResponse
  withReadBehavior: 'passthrough' | 'throw-non-op'
}

const mockState: OnePasswordMockState = {
  accountArgs: ['--account', 'acct.1password.com'],
  discoveredItems: [],
  fieldNames: [],
  lastDiscoverOptions: undefined,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: 'secret-token' }),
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
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:discover') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function discoverItemsForCredential(_tags, options) {
            state.lastDiscoverOptions = options
            return state.discoveredItems
          }
          export async function onePasswordAccountArgs() {
            return state.accountArgs
          }
          export async function opItemFieldNames() {
            return state.fieldNames
          }
        `,
      }
    }
    if (url === 'mock:request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function withOnePasswordRead(_account, _args, operation) {
            if (state.withReadBehavior === 'throw-non-op') {
              throw new Error('non-op wrapper failure')
            }
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/one-password.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:child-process' }
      }
      if (specifier === './one-password/discover.mts') {
        return { shortCircuit: true, url: 'mock:discover' }
      }
      if (specifier === './one-password/request.mts') {
        return { shortCircuit: true, url: 'mock:request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const onePassword =
  await import('../../../../.vowen/scripts/auth/one-password.mts')

test.after(() => {
  hooks.deregister()
})

const VALID_BINDING_ID = 'a'.repeat(64)
const OTHER_BINDING_ID = 'b'.repeat(64)
const VALID_SOURCE = {
  account: 'ACCT1234567890123456789012',
  bindingId: VALID_BINDING_ID,
  field: 'api_token-1',
  item: 'ITEM1234567890123456789012',
  vault: 'VAUL1234567890123456789012',
}

function resetMocks(): void {
  mockState.accountArgs = ['--account', 'acct.1password.com']
  mockState.discoveredItems = []
  mockState.fieldNames = []
  mockState.lastDiscoverOptions = undefined
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0, stdout: 'secret-token' })
  mockState.withReadBehavior = 'passthrough'
}

test('validateCredentialOnePasswordSource validates shape and identifiers', () => {
  assert.throws(
    () => onePassword.validateCredentialOnePasswordSource(null),
    /Saw an invalid source/,
  )
  assert.throws(
    () => onePassword.validateCredentialOnePasswordSource([]),
    /Saw an invalid source/,
  )
  assert.throws(
    () => onePassword.validateCredentialOnePasswordSource('bad'),
    /Saw an invalid source/,
  )
  assert.throws(
    () =>
      onePassword.validateCredentialOnePasswordSource({
        ...VALID_SOURCE,
        bindingId: 'short',
      }),
    /Saw missing stable identifiers/,
  )
  assert.throws(
    () =>
      onePassword.validateCredentialOnePasswordSource({
        ...VALID_SOURCE,
        account: 'bad',
      }),
    /Saw missing stable identifiers/,
  )
  assert.throws(
    () =>
      onePassword.validateCredentialOnePasswordSource({
        ...VALID_SOURCE,
        field: 'bad field!',
      }),
    /Saw missing stable identifiers/,
  )

  const validated = onePassword.validateCredentialOnePasswordSource({
    ...VALID_SOURCE,
    extra: 'ignored',
  })
  assert.deepEqual(validated, VALID_SOURCE)
})

test('readCredentialOnePasswordSource and writeCredentialOnePasswordSource round-trip in isolated temp state', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-op-source-'))
  const prevStateDir = process.env['VOWEN_STATE_DIR']
  process.env['VOWEN_STATE_DIR'] = dir
  t.after(() => {
    if (prevStateDir === undefined) {
      delete process.env['VOWEN_STATE_DIR']
    } else {
      process.env['VOWEN_STATE_DIR'] = prevStateDir
    }
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(
    await onePassword.readCredentialOnePasswordSource(VALID_BINDING_ID),
    undefined,
  )

  await onePassword.writeCredentialOnePasswordSource(VALID_SOURCE)
  assert.deepEqual(
    await onePassword.readCredentialOnePasswordSource(VALID_BINDING_ID),
    VALID_SOURCE,
  )

  // Mismatched bindingId stored inside file returns undefined
  const mismatchDir = path.join(dir, 'credentials', 'one-password')
  mkdirSync(mismatchDir, { recursive: true, mode: 0o700 })
  writeFileSync(
    path.join(mismatchDir, `${OTHER_BINDING_ID}.json`),
    JSON.stringify(VALID_SOURCE),
    { mode: 0o600 },
  )
  assert.equal(
    await onePassword.readCredentialOnePasswordSource(OTHER_BINDING_ID),
    undefined,
  )
})

test('isVowenTokenValue checks printable ASCII and bounds', () => {
  assert.equal(onePassword.isVowenTokenValue('valid_token-123!'), true)
  assert.equal(onePassword.isVowenTokenValue(''), false)
  assert.equal(onePassword.isVowenTokenValue('has space'), false)
  assert.equal(onePassword.isVowenTokenValue('has\nnewline'), false)
  assert.equal(onePassword.isVowenTokenValue('a'.repeat(4097)), false)
  assert.equal(onePassword.isVowenTokenValue(123), false)
})

test('readCredentialOnePasswordValue handles success, timeout, command failure, invalid value, and wrapper errors', async () => {
  resetMocks()

  const value = await onePassword.readCredentialOnePasswordValue(VALID_SOURCE)
  assert.equal(value, 'secret-token')
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'read',
    `op://${VALID_SOURCE.vault}/${VALID_SOURCE.item}/${VALID_SOURCE.field}`,
    '--account',
    VALID_SOURCE.account,
    '--no-newline',
  ])

  // Custom run option: timeout
  await assert.rejects(
    () =>
      onePassword.readCredentialOnePasswordValue(VALID_SOURCE, {
        run: () => ({
          status: null,
          error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
          pid: 1,
          output: [null, '', ''],
          stdout: '',
          stderr: '',
          signal: null,
        }),
      }),
    err =>
      err instanceof CredentialOperationError && err.code === 'source-timeout',
  )

  // Non-zero status
  await assert.rejects(
    () =>
      onePassword.readCredentialOnePasswordValue(VALID_SOURCE, {
        run: () => ({
          status: 1,
          pid: 1,
          output: [null, '', ''],
          stdout: '',
          stderr: '',
          signal: null,
        }),
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )

  // Invalid stdout value
  await assert.rejects(
    () =>
      onePassword.readCredentialOnePasswordValue(VALID_SOURCE, {
        run: () => ({
          status: 0,
          pid: 1,
          output: [null, 'bad token', ''],
          stdout: 'bad token',
          stderr: '',
          signal: null,
        }),
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-value-invalid',
  )

  // Non-CredentialOperationError (e.g. invalid source) maps to source-command-failed
  await assert.rejects(
    () =>
      onePassword.readCredentialOnePasswordValue({
        ...VALID_SOURCE,
        account: 'bad',
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )
})

test('readOnePasswordField handles discovery ambiguity, field matching, read outcomes, and wrapper errors', async () => {
  resetMocks()

  // 0 candidates -> undefined
  assert.equal(
    await onePassword.readOnePasswordField({
      fieldLabels: ['token'],
      tags: ['vowen'],
    }),
    undefined,
  )
  assert.deepEqual(mockState.lastDiscoverOptions, {})

  // Single candidate, no matching field -> undefined
  mockState.discoveredItems = [
    {
      id: 'item-id',
      title: 'Test',
      vault: 'Vault',
      category: 'LOGIN',
      tags: ['vowen'],
    },
  ]
  mockState.fieldNames = ['username']
  assert.equal(
    await onePassword.readOnePasswordField({
      fieldLabels: ['token'],
      tags: ['vowen'],
      titlePatterns: ['Test'],
      vault: 'Vault',
    }),
    undefined,
  )
  assert.deepEqual(mockState.lastDiscoverOptions, {
    titlePatterns: ['Test'],
    vault: 'Vault',
  })

  // Matching field, success with account args and without account args
  mockState.fieldNames = ['token']
  mockState.spawnHandler = () => ({ status: 0, stdout: 'tok_123' })
  assert.equal(
    await onePassword.readOnePasswordField({
      fieldLabels: ['token'],
      tags: ['vowen'],
    }),
    'tok_123',
  )

  mockState.accountArgs = []
  assert.equal(
    await onePassword.readOnePasswordField({
      fieldLabels: ['token'],
      tags: ['vowen'],
    }),
    'tok_123',
  )

  // Invalid token value -> undefined
  mockState.spawnHandler = () => ({ status: 0, stdout: 'invalid token' })
  assert.equal(
    await onePassword.readOnePasswordField({
      fieldLabels: ['token'],
      tags: ['vowen'],
    }),
    undefined,
  )

  // Timeout error -> one-password-auth-pending
  mockState.spawnHandler = () => ({
    status: null,
    error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
  })
  await assert.rejects(
    () =>
      onePassword.readOnePasswordField({
        fieldLabels: ['token'],
        tags: ['vowen'],
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-zero status -> one-password-auth-pending
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  await assert.rejects(
    () =>
      onePassword.readOnePasswordField({
        fieldLabels: ['token'],
        tags: ['vowen'],
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )

  // Non-CredentialOperationError from wrapper -> one-password-auth-pending
  mockState.withReadBehavior = 'throw-non-op'
  await assert.rejects(
    () =>
      onePassword.readOnePasswordField({
        fieldLabels: ['token'],
        tags: ['vowen'],
      }),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'one-password-auth-pending',
  )
})
