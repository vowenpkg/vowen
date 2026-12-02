import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface WriteMockState {
  promptCalls: number
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; error?: Error | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.authKeychainWriteMocks')
const mockState: WriteMockState = {
  promptCalls: 0,
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-write-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainWriteMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:auth-write-keychain-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainWriteMocks')]
          export async function withCredentialKeychainPrompt(operation) {
            state.promptCalls += 1
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/keychain/write.mts')
    ) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:auth-write-child-process' }
      }
      if (specifier === '../keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:auth-write-keychain-prompt' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildMacOSKeychainWriteCommand, writeMacOSKeychainCredential } =
  await import('../../../../../.vowen/scripts/auth/keychain/write.mts')

test.after(() => {
  hooks.deregister()
})

function resetMockState(): void {
  mockState.promptCalls = 0
  mockState.spawnSyncCalls = []
  mockState.spawnSyncHandler = () => ({ status: 0 })
}

test('buildMacOSKeychainWriteCommand formats quoted arguments with and without -A', () => {
  const withoutAccess = buildMacOSKeychainWriteCommand({
    account: 'acct"1',
    service: 'svc\\one',
    value: 'secret "val" \\ end',
  })
  assert.equal(
    withoutAccess,
    'add-generic-password -U -a "acct\\"1" -s "svc\\\\one" -w "secret \\"val\\" \\\\ end"',
  )

  const withAccess = buildMacOSKeychainWriteCommand(
    {
      account: 'acct',
      service: 'svc',
      value: 'tok',
    },
    { allowAllApplications: true },
  )
  assert.equal(
    withAccess,
    'add-generic-password -U -A -a "acct" -s "svc" -w "tok"',
  )

  const falseAccess = buildMacOSKeychainWriteCommand(
    {
      account: 'acct',
      service: 'svc',
      value: 'tok',
    },
    { allowAllApplications: false },
  )
  assert.equal(
    falseAccess,
    'add-generic-password -U -a "acct" -s "svc" -w "tok"',
  )
})

test('buildMacOSKeychainWriteCommand rejects invalid characters and oversized commands', () => {
  for (const bad of ['', 'bad\nline', 'non-ascii-é']) {
    assert.throws(
      () =>
        buildMacOSKeychainWriteCommand({
          account: 'acct',
          service: 'svc',
          value: bad,
        }),
      /Keychain credential input is invalid/,
    )
  }

  assert.throws(
    () =>
      buildMacOSKeychainWriteCommand({
        account: 'acct',
        service: 'svc',
        value: 'x'.repeat(4095),
      }),
    /Keychain credential input is too long/,
  )
})

test('writeMacOSKeychainCredential succeeds when security exits 0 without error', async () => {
  resetMockState()
  await writeMacOSKeychainCredential(
    { account: 'acct', service: 'svc', value: 'secret' },
    { allowAllApplications: true },
  )

  assert.equal(mockState.promptCalls, 1)
  assert.equal(mockState.spawnSyncCalls.length, 1)
  const call = mockState.spawnSyncCalls[0]!
  assert.equal(call.command, '/usr/bin/security')
  assert.deepEqual(call.args, ['-q', '-i'])
  assert.equal(
    call.options['input'],
    'add-generic-password -U -A -a "acct" -s "svc" -w "secret"\n',
  )
  assert.equal(call.options['shell'], false)
  assert.equal(call.options['maxBuffer'], 8192)
})

test('writeMacOSKeychainCredential throws CredentialOperationError on non-zero exit, spawn error, or throw', async () => {
  resetMockState()
  mockState.spawnSyncHandler = () => ({ status: 1 })
  await assert.rejects(
    () =>
      writeMacOSKeychainCredential({
        account: 'acct',
        service: 'svc',
        value: 'secret',
      }),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'keychain-write-failed',
  )

  resetMockState()
  mockState.spawnSyncHandler = () => ({
    status: 0,
    error: new Error('spawn failed'),
  })
  await assert.rejects(
    () =>
      writeMacOSKeychainCredential({
        account: 'acct',
        service: 'svc',
        value: 'secret',
      }),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'keychain-write-failed',
  )

  resetMockState()
  mockState.spawnSyncHandler = () => {
    throw new Error('unexpected sync failure')
  }
  await assert.rejects(
    () =>
      writeMacOSKeychainCredential({
        account: 'acct',
        service: 'svc',
        value: 'secret',
      }),
    (err: unknown) =>
      err instanceof CredentialOperationError &&
      err.code === 'keychain-write-failed',
  )
})
