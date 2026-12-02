import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface StoreMockState {
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
  winRead: (service: string, account: string) => Promise<string | undefined>
  winWrite: (service: string, account: string, value: string) => Promise<void>
  winDelete: (service: string, account: string) => Promise<'removed' | 'absent'>
  linuxRead: (service: string, account: string) => Promise<string | undefined>
  linuxWrite: (service: string, account: string, value: string) => Promise<void>
  linuxDelete: (
    service: string,
    account: string,
  ) => Promise<'removed' | 'absent'>
  macWriteCalls: Array<{
    entry: { service: string; account: string; value: string }
    options: Record<string, unknown>
  }>
  macWriteHandler: (
    entry: { service: string; account: string; value: string },
    options: Record<string, unknown>,
  ) => Promise<void>
  promptCalls: number
  readPromptKeys: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.authKeychainStoreMocks')
const mockState: StoreMockState = {
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
  winRead: async () => 'win-val',
  winWrite: async () => undefined,
  winDelete: async () => 'removed',
  linuxRead: async () => 'linux-val',
  linuxWrite: async () => undefined,
  linuxDelete: async () => 'removed',
  macWriteCalls: [],
  macWriteHandler: async () => undefined,
  promptCalls: 0,
  readPromptKeys: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-store-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainStoreMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:auth-store-windows') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainStoreMocks')]
          export const readWindowsSecret = (s, a) => state.winRead(s, a)
          export const writeWindowsSecret = (s, a, v) => state.winWrite(s, a, v)
          export const deleteWindowsSecret = (s, a) => state.winDelete(s, a)
        `,
      }
    }
    if (url === 'mock:auth-store-linux') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainStoreMocks')]
          export const readLinuxSecret = (s, a) => state.linuxRead(s, a)
          export const writeLinuxSecret = (s, a, v) => state.linuxWrite(s, a, v)
          export const deleteLinuxSecret = (s, a) => state.linuxDelete(s, a)
        `,
      }
    }
    if (url === 'mock:auth-store-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainStoreMocks')]
          export async function withCredentialKeychainPrompt(op) {
            state.promptCalls += 1
            return await op()
          }
          export async function withCredentialKeychainRead(key, op) {
            state.readPromptKeys.push(key)
            return await op()
          }
        `,
      }
    }
    if (url === 'mock:auth-store-write') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainStoreMocks')]
          export async function writeMacOSKeychainCredential(entry, options) {
            state.macWriteCalls.push({ entry, options })
            return await state.macWriteHandler(entry, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/keychain/store.mts')
    ) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:auth-store-child-process' }
      }
      if (specifier === './windows.mts') {
        return { shortCircuit: true, url: 'mock:auth-store-windows' }
      }
      if (specifier === './linux.mts') {
        return { shortCircuit: true, url: 'mock:auth-store-linux' }
      }
      if (specifier === '../keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:auth-store-prompt' }
      }
      if (specifier === './write.mts') {
        return { shortCircuit: true, url: 'mock:auth-store-write' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CredentialKeychainReadError,
  clearCache,
  credentialKeychainReadKey,
  deleteSecret,
  interpretCredentialKeychainDelete,
  interpretCredentialKeychainRead,
  readSecret,
  writeSecret,
} = await import('../../../../../.vowen/scripts/auth/keychain/store.mts')

test.after(() => {
  hooks.deregister()
})

function mockPlatform(t: test.TestContext, platform: NodeJS.Platform): void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  })
}

function withEnvVar(
  t: test.TestContext,
  key: string,
  value: string | undefined,
): void {
  const hadKey = Object.hasOwn(process.env, key)
  const previous = process.env[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
  t.after(() => {
    if (hadKey && previous !== undefined) {
      process.env[key] = previous
    } else {
      delete process.env[key]
    }
  })
}

function resetMocks(): void {
  clearCache()
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  mockState.winRead = async () => 'win-val'
  mockState.winWrite = async () => undefined
  mockState.winDelete = async () => 'removed'
  mockState.linuxRead = async () => 'linux-val'
  mockState.linuxWrite = async () => undefined
  mockState.linuxDelete = async () => 'removed'
  mockState.macWriteCalls = []
  mockState.macWriteHandler = async () => undefined
  mockState.promptCalls = 0
  mockState.readPromptKeys = []
}

test('CredentialKeychainReadError and credentialKeychainReadKey format metadata deterministically', () => {
  const cancelled = new CredentialKeychainReadError('cancelled', 128)
  assert.equal(cancelled.code, 'ERR_CREDENTIAL_KEYCHAIN_ATTENTION')
  assert.equal(cancelled.reason, 'cancelled')
  assert.equal(cancelled.status, 128)
  assert.match(cancelled.message, /was cancelled/)

  const uncertain = new CredentialKeychainReadError('uncertain-failure', 1)
  assert.equal(uncertain.reason, 'uncertain-failure')
  assert.equal(uncertain.status, 1)
  assert.match(uncertain.message, /Native exit status: 1\./)

  const unknownStatus = new CredentialKeychainReadError(
    'uncertain-failure',
    null,
  )
  assert.match(unknownStatus.message, /Native exit status: unknown\./)

  const keyA = credentialKeychainReadKey({ service: 'svc', account: 'acct' })
  const keyB = credentialKeychainReadKey({ service: 'svc', account: 'acct' })
  const keyC = credentialKeychainReadKey({ service: 'svc', account: 'other' })
  assert.match(keyA, /^[a-f0-9]{64}$/u)
  assert.equal(keyA, keyB)
  assert.notEqual(keyA, keyC)
})

test('interpretCredentialKeychainRead and interpretCredentialKeychainDelete handle all exit statuses', () => {
  assert.equal(
    interpretCredentialKeychainRead({ status: 0, stdout: '  tok\n' }),
    'tok',
  )
  assert.equal(
    interpretCredentialKeychainRead({ status: 0, stdout: '   ' }),
    undefined,
  )
  assert.equal(
    interpretCredentialKeychainRead({ status: 44, stdout: '' }),
    undefined,
  )
  assert.throws(
    () => interpretCredentialKeychainRead({ status: 128, stdout: '' }),
    (err: unknown) =>
      err instanceof CredentialKeychainReadError && err.reason === 'cancelled',
  )
  assert.throws(
    () => interpretCredentialKeychainRead({ status: 2, stdout: '' }),
    (err: unknown) =>
      err instanceof CredentialKeychainReadError &&
      err.reason === 'uncertain-failure' &&
      err.status === 2,
  )

  assert.equal(interpretCredentialKeychainDelete({ status: 0 }), 'removed')
  assert.equal(interpretCredentialKeychainDelete({ status: 44 }), 'absent')
  assert.throws(
    () => interpretCredentialKeychainDelete({ status: 128 }),
    (err: unknown) =>
      err instanceof CredentialKeychainReadError && err.reason === 'cancelled',
  )
  assert.throws(
    () => interpretCredentialKeychainDelete({ status: null }),
    (err: unknown) =>
      err instanceof CredentialKeychainReadError &&
      err.reason === 'uncertain-failure' &&
      err.status === null,
  )
})

test('readSecret, writeSecret, and deleteSecret dispatch for darwin and cache/deduplicate reads', async t => {
  resetMocks()
  mockPlatform(t, 'darwin')
  withEnvVar(t, 'VITEST', undefined)
  withEnvVar(t, 'VITEST_WORKER_ID', undefined)

  let resolveFirst!: (val: {
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }) => void
  mockState.spawnHandler = () =>
    new Promise(resolve => {
      resolveFirst = resolve
    })

  const addr = { service: 'svc-mac', account: 'acct-mac' }
  const pending1 = readSecret(addr)
  const pending2 = readSecret(addr)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.command, '/usr/bin/security')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    'find-generic-password',
    '-s',
    'svc-mac',
    '-a',
    'acct-mac',
    '-w',
  ])

  resolveFirst({ code: 0, signal: null, stdout: 'mac-secret\n', stderr: '' })
  assert.equal(await pending1, 'mac-secret')
  assert.equal(await pending2, 'mac-secret')
  assert.equal(await readSecret(addr), 'mac-secret')
  assert.equal(mockState.spawnCalls.length, 1)

  await writeSecret({ ...addr, value: 'updated-secret' })
  assert.equal(mockState.macWriteCalls.length, 1)
  assert.deepEqual(mockState.macWriteCalls[0]!.options, {
    allowAllApplications: true,
  })
  assert.equal(await readSecret(addr), 'updated-secret')
  assert.equal(mockState.spawnCalls.length, 1)

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.equal(await deleteSecret(addr), 'removed')
  assert.deepEqual(mockState.spawnCalls[1]!.args, [
    'delete-generic-password',
    '-s',
    'svc-mac',
    '-a',
    'acct-mac',
  ])
  assert.equal(await readSecret(addr), undefined)
  assert.equal(mockState.spawnCalls.length, 2)
})

test('readSecret, writeSecret, and deleteSecret dispatch for win32, linux, and unsupported platforms', async t => {
  resetMocks()
  withEnvVar(t, 'VITEST', undefined)
  withEnvVar(t, 'VITEST_WORKER_ID', undefined)

  mockPlatform(t, 'win32')
  const winAddr = { service: 'svc-win', account: 'acct-win' }
  assert.equal(await readSecret(winAddr), 'win-val')
  await writeSecret({ ...winAddr, value: 'win-new' })
  assert.equal(await deleteSecret(winAddr), 'removed')

  resetMocks()
  mockPlatform(t, 'linux')
  const linuxAddr = { service: 'svc-lin', account: 'acct-lin' }
  assert.equal(await readSecret(linuxAddr), 'linux-val')
  await writeSecret({ ...linuxAddr, value: 'lin-new' })
  assert.equal(await deleteSecret(linuxAddr), 'removed')

  resetMocks()
  mockPlatform(t, 'freebsd')
  const otherAddr = { service: 'svc-other', account: 'acct-other' }
  assert.equal(await readSecret(otherAddr), undefined)
  await assert.rejects(
    () => writeSecret({ ...otherAddr, value: 'x' }),
    /Unsupported credential storage platform: freebsd\./,
  )
  assert.equal(await deleteSecret(otherAddr), 'absent')
})

test('readSecret, writeSecret, and deleteSecret respect VITEST safety guard', async t => {
  resetMocks()
  withEnvVar(t, 'VITEST', 'true')
  withEnvVar(t, 'VITEST_WORKER_ID', undefined)

  const addr = { service: 'svc-vitest', account: 'acct-vitest' }
  assert.equal(await readSecret(addr), undefined)
  await assert.rejects(
    () => writeSecret({ ...addr, value: 'x' }),
    /Tests must inject credential storage/,
  )
  await assert.rejects(
    () => deleteSecret(addr),
    /Tests must inject credential storage/,
  )

  withEnvVar(t, 'VITEST', undefined)
  withEnvVar(t, 'VITEST_WORKER_ID', '1')
  assert.equal(await readSecret(addr), undefined)
  await assert.rejects(
    () => writeSecret({ ...addr, value: 'x' }),
    /Tests must inject credential storage/,
  )
})
