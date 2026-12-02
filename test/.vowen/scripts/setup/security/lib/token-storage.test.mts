import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface SpawnMockResult {
  status: number | null
  stderr?: string
  stdout?: string
}

interface KeychainCall {
  account: string
  op: 'delete' | 'read' | 'write'
  service: string
  value?: string
}

interface TokenStorageMockState {
  keychainCalls: KeychainCall[]
  readSecretHandler: (address: {
    account: string
    service: string
  }) => Promise<string | undefined> | string | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => SpawnMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.tokenStorageMocks')
const mockState: TokenStorageMockState = {
  keychainCalls: [],
  readSecretHandler: () => undefined,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:token-storage-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.tokenStorageMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ args, command, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:token-storage-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.tokenStorageMocks')]
          export async function deleteSecret(address) {
            state.keychainCalls.push({
              account: address.account,
              op: 'delete',
              service: address.service,
            })
            return 'removed'
          }
          export async function readSecret(address) {
            state.keychainCalls.push({
              account: address.account,
              op: 'read',
              service: address.service,
            })
            return await state.readSecretHandler(address)
          }
          export async function writeSecret(entry) {
            state.keychainCalls.push({
              account: entry.account,
              op: 'write',
              service: entry.service,
              value: entry.value,
            })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/token-storage.mts',
      )
    ) {
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: 'mock:token-storage-child-process' }
      }
      if (specifier === '../../../auth/keychain/store.mts') {
        return { shortCircuit: true, url: 'mock:token-storage-keychain-store' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  deleteLinux,
  deleteMacOS,
  deleteTokenFromKeychain,
  deleteWindows,
  detectPlatform,
  getWindowsDpapiFilePath,
  keychainAvailable,
  readLinux,
  readMacOS,
  readTokenFromKeychain,
  readWindows,
  readWindowsDpapiFile,
  writeLinux,
  writeMacOS,
  writeTokenToKeychain,
  writeWindows,
  writeWindowsDpapiFile,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/token-storage.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.keychainCalls.length = 0
  mockState.readSecretHandler = () => undefined
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
}

function withTempAppData(
  t: test.TestContext,
  appDataValue: string | undefined,
): void {
  const prev = process.env['APPDATA']
  if (appDataValue === undefined) {
    delete process.env['APPDATA']
  } else {
    process.env['APPDATA'] = appDataValue
  }
  t.after(() => {
    if (prev === undefined) {
      delete process.env['APPDATA']
    } else {
      process.env['APPDATA'] = prev
    }
  })
}

test('detectPlatform maps darwin, linux, win32, and unsupported platforms', t => {
  let currentPlatform: NodeJS.Platform = 'darwin'
  t.mock.method(os, 'platform', () => currentPlatform)

  assert.equal(detectPlatform(), 'darwin')
  currentPlatform = 'linux'
  assert.equal(detectPlatform(), 'linux')
  currentPlatform = 'win32'
  assert.equal(detectPlatform(), 'win32')
  currentPlatform = 'freebsd'
  assert.equal(detectPlatform(), 'other')
})

test('getWindowsDpapiFilePath uses APPDATA when set and falls back to homedir', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-appdata-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  withTempAppData(t, dir)
  assert.equal(
    getWindowsDpapiFilePath(),
    path.join(dir, 'vowen-security', 'token.enc'),
  )

  delete process.env['APPDATA']
  t.mock.method(os, 'homedir', () => path.join(dir, 'home'))
  assert.equal(
    getWindowsDpapiFilePath(),
    path.join(dir, 'home', 'AppData', 'Roaming', 'vowen-security', 'token.enc'),
  )
})

test('keychainAvailable reports availability across platforms', t => {
  resetMocks()
  let currentPlatform: NodeJS.Platform = 'darwin'
  t.mock.method(os, 'platform', () => currentPlatform)

  assert.deepEqual(keychainAvailable(), {
    available: true,
    installHint: undefined,
    toolName: 'security(1)',
  })

  currentPlatform = 'linux'
  mockState.spawnHandler = () => ({ status: 0 })
  assert.deepEqual(keychainAvailable(), {
    available: true,
    installHint: undefined,
    toolName: 'secret-tool',
  })

  mockState.spawnHandler = () => ({ status: 1 })
  const missingLinux = keychainAvailable()
  assert.equal(missingLinux.available, false)
  assert.equal(missingLinux.toolName, 'secret-tool')
  assert.match(missingLinux.installHint ?? '', /libsecret-tools/u)

  currentPlatform = 'win32'
  assert.deepEqual(keychainAvailable(), {
    available: true,
    installHint: undefined,
    toolName: 'PowerShell (CredentialManager / DPAPI)',
  })

  currentPlatform = 'freebsd'
  const other = keychainAvailable()
  assert.equal(other.available, false)
  assert.equal(other.toolName, 'n/a')
  assert.match(other.installHint ?? '', /Platform freebsd is not supported/u)
})

test('macOS helpers and darwin dispatch read, write, and delete tokens', async t => {
  resetMocks()
  t.mock.method(os, 'platform', () => 'darwin')

  await writeMacOS('tok-mac', 'SOCKET_API_TOKEN')
  await deleteMacOS('SOCKET_API_TOKEN')
  await deleteMacOS('SOCKET_API_TOKEN', { service: 'custom-svc' })

  mockState.readSecretHandler = ({ account }) =>
    account === 'SOCKET_API_KEY' ? 'key-from-second-slot' : undefined
  assert.equal(
    await readMacOS('SOCKET_API_TOKEN', { service: 'custom-svc' }),
    undefined,
  )
  assert.equal(await readTokenFromKeychain(), 'key-from-second-slot')

  mockState.readSecretHandler = () => undefined
  assert.equal(await readTokenFromKeychain(), undefined)

  await writeTokenToKeychain('tok-123')
  await deleteTokenFromKeychain()

  assert.ok(
    mockState.keychainCalls.some(
      call =>
        call.op === 'write' &&
        call.service === 'vowen-security' &&
        call.account === 'SOCKET_API_KEY' &&
        call.value === 'tok-123',
    ),
  )
  assert.ok(
    mockState.keychainCalls.some(
      call =>
        call.op === 'delete' &&
        call.service === 'custom-svc' &&
        call.account === 'SOCKET_API_TOKEN',
    ),
  )
})

test('Linux helpers and linux dispatch read, write, error, and delete tokens', async t => {
  resetMocks()
  t.mock.method(os, 'platform', () => 'linux')

  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.equal(readLinux('SOCKET_API_TOKEN'), undefined)

  mockState.spawnHandler = () => ({ status: 0, stdout: '   \n' })
  assert.equal(
    readLinux('SOCKET_API_TOKEN', { service: 'custom-linux' }),
    undefined,
  )

  mockState.spawnHandler = (_cmd, args) =>
    args.includes('SOCKET_API_KEY')
      ? { status: 0, stdout: '  linux-tok \n' }
      : { status: 1, stdout: '' }
  assert.equal(await readTokenFromKeychain(), 'linux-tok')

  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.equal(await readTokenFromKeychain(), undefined)

  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
  writeLinux('tok-linux', 'SOCKET_API_TOKEN')
  await writeTokenToKeychain('tok-linux-all')
  deleteLinux('SOCKET_API_TOKEN', { service: 'custom-linux' })
  await deleteTokenFromKeychain()

  mockState.spawnHandler = () => ({ status: 2, stderr: 'dbus offline' })
  assert.throws(
    () => writeLinux('tok-linux', 'SOCKET_API_TOKEN'),
    /secret-tool store failed \(exit 2, user=SOCKET_API_TOKEN\): dbus offline/u,
  )
})

test('Windows helpers, DPAPI fallback, and win32 dispatch handle all paths', async t => {
  resetMocks()
  t.mock.method(os, 'platform', () => 'win32')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-win-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  withTempAppData(t, dir)

  // readWindows direct CredentialManager hit
  mockState.spawnHandler = () => ({ status: 0, stdout: ' win-cred \r\n' })
  assert.equal(
    readWindows('SOCKET_API_TOKEN', { service: 'custom-win' }),
    'win-cred',
  )

  // readWindows falls back to DPAPI when CredentialManager returns empty or fails
  mockState.spawnHandler = () => ({ status: 0, stdout: '   ' })
  assert.equal(readWindows('SOCKET_API_TOKEN'), undefined)

  // DPAPI file missing
  assert.equal(readWindowsDpapiFile(), undefined)

  // writeWindows succeeds via CredentialManager without touching DPAPI file
  mockState.spawnHandler = () => ({ status: 0, stderr: '' })
  writeWindows('tok-win', 'SOCKET_API_TOKEN')
  const dpapiFile = getWindowsDpapiFilePath()
  assert.equal(existsSync(dpapiFile), false)

  // writeWindows falls back to writeWindowsDpapiFile (creating parent dir first, then reusing existing dir)
  mockState.spawnHandler = (_cmd, args) => {
    const script = args[2] ?? ''
    if (script.includes('New-StoredCredential')) {
      return { status: 1, stderr: 'no CredentialManager' }
    }
    writeFileSync(dpapiFile, 'base64-ciphertext')
    return { status: 0, stderr: '' }
  }
  await writeTokenToKeychain('tok-dpapi')
  assert.equal(existsSync(dpapiFile), true)

  // writeWindowsDpapiFile throws when PowerShell fails
  mockState.spawnHandler = () => ({ status: 1, stderr: 'dpapi denied' })
  assert.throws(
    () => writeWindowsDpapiFile('tok-dpapi'),
    /DPAPI file write failed: dpapi denied/u,
  )

  // readWindowsDpapiFile returns undefined on PowerShell failure or blank output, else trimmed token
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.equal(readWindowsDpapiFile(), undefined)

  mockState.spawnHandler = () => ({ status: 0, stdout: '  \n' })
  assert.equal(readWindowsDpapiFile(), undefined)

  mockState.spawnHandler = (_cmd, args) => {
    const script = args[2] ?? ''
    if (script.includes('Get-StoredCredential')) {
      return { status: 1, stdout: '' }
    }
    return { status: 0, stdout: ' decrypted-tok \r\n' }
  }
  assert.equal(await readTokenFromKeychain(), 'decrypted-tok')

  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.equal(await readTokenFromKeychain(), undefined)

  // deleteWindows removes DPAPI file, skips when absent, and ignores safeDeleteSync errors on symlinks
  mockState.spawnHandler = () => ({ status: 0 })
  await deleteTokenFromKeychain()
  assert.equal(existsSync(dpapiFile), false)

  deleteWindows('SOCKET_API_TOKEN', { service: 'custom-win' })

  const symlinkTarget = path.join(dir, 'real-target.txt')
  writeFileSync(symlinkTarget, 'keep')
  mkdirSync(path.dirname(dpapiFile), { recursive: true })
  symlinkSync(symlinkTarget, dpapiFile)
  assert.doesNotThrow(() => deleteWindows('SOCKET_API_TOKEN'))
  assert.equal(existsSync(symlinkTarget), true)
})

test('cross-platform dispatch validates token input and handles unsupported platforms', async t => {
  resetMocks()
  t.mock.method(os, 'platform', () => 'freebsd')

  assert.equal(await readTokenFromKeychain(), undefined)
  await assert.doesNotReject(() => deleteTokenFromKeychain())

  await assert.rejects(() => writeTokenToKeychain(''), TypeError)
  await assert.rejects(
    () => writeTokenToKeychain(123 as unknown as string),
    TypeError,
  )
  await assert.rejects(
    () => writeTokenToKeychain('valid-token'),
    /Unsupported platform: freebsd\./u,
  )
})
