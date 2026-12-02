import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'
import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmAuthCredentialsMocks')

interface CredentialsMockState {
  scratchCwd: string
  win32: boolean
  safeDeleteCalls: string[]
  safeDeleteError: Error | undefined
  spawnSyncCalls: Array<{ command: string; args: string[]; options: unknown }>
  spawnSyncHandler: (
    command: string,
    args: string[],
    options: unknown,
  ) => { status: number | null; stdout?: unknown; error?: Error }
  readNpmRegistryTokenHandler: () => Promise<string | undefined>
  writeSecretCalls: unknown[]
  readPnpmRegistryTokenHandler: () => string | undefined
  withOnePasswordReadCalls: Array<{
    account: string
    args: readonly string[]
    options: unknown
  }>
}

const mockState: CredentialsMockState = {
  scratchCwd: os.tmpdir(),
  win32: false,
  safeDeleteCalls: [],
  safeDeleteError: undefined,
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stdout: '' }),
  readNpmRegistryTokenHandler: async () => undefined,
  writeSecretCalls: [],
  readPnpmRegistryTokenHandler: () => undefined,
  withOnePasswordReadCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TARGET_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/auth/credentials.mts',
)
const SAFE_FS_URL = resolveUrl('../../../../../.vowen/scripts/fs/safe.mts')
const PLATFORM_URL = resolveUrl(
  '../../../../../.vowen/scripts/constants/platform.mts',
)
const PROVIDER_CREDS_URL = resolveUrl(
  '../../../../../.vowen/scripts/ai/provider/credentials.mts',
)
const CHILD_PROCESS_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/child-process.mts',
)
const KEYCHAIN_STORE_URL = resolveUrl(
  '../../../../../.vowen/scripts/auth/keychain/store.mts',
)
const ONE_PASSWORD_URL = resolveUrl(
  '../../../../../.vowen/scripts/auth/one-password/request.mts',
)
const NPM_SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/shared.mts',
)
const AUTH_TOKEN_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/auth-token.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cred-safe-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export function safeDeleteSync(targetPath) {
            state.safeDeleteCalls.push(targetPath)
            if (state.safeDeleteError) {
              throw state.safeDeleteError
            }
          }
        `,
      }
    }
    if (url === 'mock:cred-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:cred-provider') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export async function readNpmRegistryToken() {
            return await state.readNpmRegistryTokenHandler()
          }
        `,
      }
    }
    if (url === 'mock:cred-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:cred-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { CredentialKeychainReadError } from ${JSON.stringify(KEYCHAIN_STORE_URL)}
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export async function writeSecret(address) {
            state.writeSecretCalls.push(address)
          }
        `,
      }
    }
    if (url === 'mock:cred-one-password') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export async function withOnePasswordRead(account, args, operation, options) {
            state.withOnePasswordReadCalls.push({ account, args, options })
            return await operation()
          }
        `,
      }
    }
    if (url === 'mock:cred-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export function npmScratchCwd() {
            return state.scratchCwd
          }
        `,
      }
    }
    if (url === 'mock:cred-auth-token') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthCredentialsMocks')]
          export function readPnpmRegistryToken() {
            return state.readPnpmRegistryTokenHandler()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === SAFE_FS_URL) {
        return { shortCircuit: true, url: 'mock:cred-safe-fs' }
      }
      if (resolved.url === PLATFORM_URL) {
        return { shortCircuit: true, url: 'mock:cred-platform' }
      }
      if (resolved.url === PROVIDER_CREDS_URL) {
        return { shortCircuit: true, url: 'mock:cred-provider' }
      }
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: 'mock:cred-child-process' }
      }
      if (resolved.url === KEYCHAIN_STORE_URL) {
        return { shortCircuit: true, url: 'mock:cred-keychain-store' }
      }
      if (resolved.url === ONE_PASSWORD_URL) {
        return { shortCircuit: true, url: 'mock:cred-one-password' }
      }
      if (resolved.url === NPM_SHARED_URL) {
        return { shortCircuit: true, url: 'mock:cred-npm-shared' }
      }
      if (resolved.url === AUTH_TOKEN_URL) {
        return { shortCircuit: true, url: 'mock:cred-auth-token' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  installNpmToken,
  npmWhoamiWithToken,
  persistNpmLoginToken,
  resolveNpmAuth,
  storeKeychainNpmToken,
} = await import('../../../../../.vowen/scripts/npm/auth/credentials.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState(scratchDir: string) {
  mockState.scratchCwd = scratchDir
  mockState.win32 = false
  mockState.safeDeleteCalls.length = 0
  mockState.safeDeleteError = undefined
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '' })
  mockState.readNpmRegistryTokenHandler = async () => undefined
  mockState.writeSecretCalls.length = 0
  mockState.readPnpmRegistryTokenHandler = () => undefined
  mockState.withOnePasswordReadCalls.length = 0
}

test('npmWhoamiWithToken writes temporary userconfig, probes npm, and cleans up even on error', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cred-whoami-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  resetMockState(dir)
  let writtenConfig = ''
  mockState.spawnSyncHandler = (_cmd, args) => {
    const configArg = args.find(arg => arg.startsWith('--userconfig='))!
    const configPath = configArg.slice('--userconfig='.length)
    writtenConfig = readFileSync(configPath, 'utf8')
    return { status: 0, stdout: '  alice \n' }
  }
  assert.equal(npmWhoamiWithToken('tok-123', { PATH: '/usr/bin' }), 'alice')
  assert.equal(writtenConfig, '//registry.npmjs.org/:_authToken=tok-123\n')
  assert.equal(mockState.safeDeleteCalls.length, 1)

  // Empty stdout or non-zero exit returns undefined
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '   ' })
  assert.equal(npmWhoamiWithToken('tok-123', {}), undefined)

  mockState.spawnSyncHandler = () => ({ status: 1, stdout: 'alice' })
  assert.equal(npmWhoamiWithToken('tok-123', {}), undefined)

  // Nullish stdout falls back to empty string
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: undefined })
  assert.equal(npmWhoamiWithToken('tok-123', {}), undefined)

  // Spawn throw + safeDeleteSync throw are both swallowed
  mockState.win32 = true
  mockState.safeDeleteError = new Error('cleanup failed')
  mockState.spawnSyncHandler = () => {
    throw new Error('spawn failed')
  }
  assert.equal(npmWhoamiWithToken('tok-123', {}), undefined)
  assert.equal(
    (mockState.spawnSyncCalls.at(-1)?.options as { shell?: boolean })?.shell,
    true,
  )
})

test('installNpmToken syncs token to both npm and pnpm and reports combined exit status', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cred-install-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({ status: 0 })
  assert.equal(installNpmToken('tok-abc', { HOME: dir }), true)
  assert.equal(mockState.spawnSyncCalls.length, 2)
  assert.equal(mockState.spawnSyncCalls[0]!.command, 'npm')
  assert.equal(mockState.spawnSyncCalls[1]!.command, 'pnpm')

  mockState.spawnSyncHandler = command => ({
    status: command === 'npm' ? 1 : 0,
  })
  assert.equal(installNpmToken('tok-abc', {}), false)

  mockState.spawnSyncHandler = command => ({
    status: command === 'pnpm' ? 1 : 0,
  })
  assert.equal(installNpmToken('tok-abc', {}), false)
})

test('storeKeychainNpmToken and persistNpmLoginToken write pnpm tokens to keychain', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cred-persist-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  resetMockState(dir)
  assert.equal(await storeKeychainNpmToken('tok-store'), true)
  assert.deepEqual(mockState.writeSecretCalls, [
    {
      service: 'socket-vowen-npm-registry',
      account: 'registry-token',
      value: 'tok-store',
    },
  ])

  resetMockState(dir)
  await persistNpmLoginToken('npm')
  assert.equal(mockState.writeSecretCalls.length, 0)

  mockState.readPnpmRegistryTokenHandler = () => undefined
  await persistNpmLoginToken('pnpm')
  assert.equal(mockState.writeSecretCalls.length, 0)

  mockState.readPnpmRegistryTokenHandler = () => 'tok-pnpm'
  await persistNpmLoginToken('pnpm')
  assert.equal(mockState.writeSecretCalls.length, 1)
})

test('resolveNpmAuth resolves ambient config, keychain, 1Password, and none fallbacks', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cred-resolve-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  // 1. Ambient config wins immediately
  resetMockState(dir)
  assert.deepEqual(
    await resolveNpmAuth(
      {},
      () => 'ambient-user',
      () => undefined,
    ),
    { account: 'ambient-user', token: undefined, source: 'ambient config' },
  )

  // 2. Keychain wins when live
  resetMockState(dir)
  mockState.readNpmRegistryTokenHandler = async () => 'kc-token'
  assert.deepEqual(
    await resolveNpmAuth(
      {},
      () => undefined,
      token => (token === 'kc-token' ? 'kc-user' : undefined),
    ),
    { account: 'kc-user', token: 'kc-token', source: 'keychain' },
  )

  // 3. Stale keychain falls through to 1Password (with OP_ACCOUNT)
  resetMockState(dir)
  mockState.readNpmRegistryTokenHandler = async () => 'stale-kc'
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '  op-token  \n' })
  assert.deepEqual(
    await resolveNpmAuth(
      { VOWEN_NPM_1PASSWORD_REF: 'op://vault/item/token', OP_ACCOUNT: 'team' },
      () => undefined,
      token => (token === 'op-token' ? 'op-user' : undefined),
    ),
    { account: 'op-user', token: 'op-token', source: '1Password' },
  )
  assert.deepEqual(mockState.withOnePasswordReadCalls[0]?.args, [
    'read',
    'op://vault/item/token',
    '--account',
    'team',
  ])

  // 4. Keychain read error (CredentialKeychainReadError) preserved through 1Password and none
  resetMockState(dir)
  const keychainErr = new CredentialKeychainReadError('cancelled', 128)
  mockState.readNpmRegistryTokenHandler = async () => {
    throw keychainErr
  }
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: 'op-token-2' })
  assert.deepEqual(
    await resolveNpmAuth(
      { VOWEN_NPM_1PASSWORD_REF: 'op://vault/item/token' },
      () => undefined,
      token => (token === 'op-token-2' ? 'op-user-2' : undefined),
    ),
    {
      account: 'op-user-2',
      keychainReadError: keychainErr,
      token: 'op-token-2',
      source: '1Password',
    },
  )
  assert.deepEqual(mockState.withOnePasswordReadCalls[0]?.args, [
    'read',
    'op://vault/item/token',
  ])

  // Keychain read error + no 1Password ref -> source 'none' with keychainReadError
  assert.deepEqual(
    await resolveNpmAuth(
      {},
      () => undefined,
      () => undefined,
    ),
    {
      account: undefined,
      keychainReadError: keychainErr,
      token: undefined,
      source: 'none',
    },
  )

  // 5. Non-CredentialKeychainReadError is rethrown
  resetMockState(dir)
  mockState.readNpmRegistryTokenHandler = async () => {
    throw new Error('unexpected keychain failure')
  }
  await assert.rejects(
    () =>
      resolveNpmAuth(
        {},
        () => undefined,
        () => undefined,
      ),
    /unexpected keychain failure/,
  )

  // 6. 1Password returns token that fails whoamiWithToken -> source 'none'
  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: 'invalid-op-tok' })
  assert.deepEqual(
    await resolveNpmAuth(
      { VOWEN_NPM_1PASSWORD_REF: 'op://vault/item/token' },
      () => undefined,
      () => undefined,
    ),
    {
      account: undefined,
      token: undefined,
      source: 'none',
    },
  )
})

test('resolveNpmAuth maps 1Password op spawn failures to CredentialOperationError', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cred-op-err-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const env = { VOWEN_NPM_1PASSWORD_REF: 'op://vault/item/token' }

  // ETIMEDOUT -> source-timeout
  resetMockState(dir)
  mockState.spawnSyncHandler = () => {
    const err = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
    return { status: null, error: err }
  }
  await assert.rejects(
    () =>
      resolveNpmAuth(
        env,
        () => undefined,
        () => undefined,
      ),
    err =>
      err instanceof CredentialOperationError && err.code === 'source-timeout',
  )

  // Other spawn error -> source-command-failed
  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({
    status: null,
    error: Object.assign(new Error('enoent'), { code: 'ENOENT' }),
  })
  await assert.rejects(
    () =>
      resolveNpmAuth(
        env,
        () => undefined,
        () => undefined,
      ),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )

  // Non-zero status -> source-command-failed
  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  await assert.rejects(
    () =>
      resolveNpmAuth(
        env,
        () => undefined,
        () => undefined,
      ),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-command-failed',
  )

  // Empty/whitespace or nullish stdout -> source-value-invalid
  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '   ' })
  await assert.rejects(
    () =>
      resolveNpmAuth(
        env,
        () => undefined,
        () => undefined,
      ),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-value-invalid',
  )

  resetMockState(dir)
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: undefined })
  await assert.rejects(
    () =>
      resolveNpmAuth(
        env,
        () => undefined,
        () => undefined,
      ),
    err =>
      err instanceof CredentialOperationError &&
      err.code === 'source-value-invalid',
  )
})
