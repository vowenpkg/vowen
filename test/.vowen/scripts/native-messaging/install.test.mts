import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface InstallMockState {
  env: Record<string, string | undefined>
  execPath: string | undefined
  existsSyncOverride: ((target: string) => boolean) | undefined
  homeDir: string
  platform: NodeJS.Platform
  redirectFromDir: string | undefined
  redirectToDir: string | undefined
  spawnSyncCalls: SpawnSyncCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.nativeMessagingInstallMocks')
const MODULE_DIR = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../../../.vowen/scripts/native-messaging',
)

const mockState: InstallMockState = {
  env: {},
  execPath: undefined,
  existsSyncOverride: undefined,
  homeDir: os.tmpdir(),
  platform: process.platform,
  redirectFromDir: undefined,
  redirectToDir: undefined,
  spawnSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:install-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingInstallMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:install-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingInstallMocks')]
          function mapTarget(target) {
            if (state.redirectFromDir && state.redirectToDir) {
              const resolved = path.resolve(target)
              if (resolved === state.redirectFromDir) {
                return state.redirectToDir
              }
              if (resolved.startsWith(state.redirectFromDir + path.sep)) {
                return path.join(state.redirectToDir, resolved.slice(state.redirectFromDir.length + 1))
              }
            }
            return target
          }
          export function existsSync(target) {
            if (state.existsSyncOverride) {
              return state.existsSyncOverride(target)
            }
            return realFs.existsSync(target)
          }
          export function mkdirSync(target, options) {
            return realFs.mkdirSync(mapTarget(target), options)
          }
          export function writeFileSync(target, data, options) {
            return realFs.writeFileSync(mapTarget(target), data, options)
          }
          export function chmodSync(target, mode) {
            return realFs.chmodSync(mapTarget(target), mode)
          }
        `,
      }
    }
    if (url === 'mock:install-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingInstallMocks')]
          export default {
            get env() {
              return state.env
            },
            get execPath() {
              return state.execPath ?? realProcess.execPath
            },
            get platform() {
              return state.platform
            },
          }
        `,
      }
    }
    if (url === 'mock:install-paths-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingInstallMocks')]
          export function getUserHomeDir() {
            return state.homeDir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/native-messaging/install.mts',
      )
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:install-child-process' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:install-fs' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:install-process' }
      }
      if (specifier === '../paths/runtime.mts') {
        return { shortCircuit: true, url: 'mock:install-paths-runtime' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { HOST_NAME, buildManifest, chromeManifestDirs, installNativeHost } =
  await import('../../../../.vowen/scripts/native-messaging/install.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(homeDir: string): void {
  mockState.env = {}
  mockState.execPath = undefined
  mockState.existsSyncOverride = undefined
  mockState.homeDir = homeDir
  mockState.platform = 'darwin'
  mockState.redirectFromDir = undefined
  mockState.redirectToDir = undefined
  mockState.spawnSyncCalls.length = 0
}

test('buildManifest constructs native messaging manifest object', () => {
  const manifest = buildManifest('/tmp/wrapper.sh', ['chrome-extension://abc/'])
  assert.deepEqual(manifest, {
    allowed_origins: ['chrome-extension://abc/'],
    description:
      'Socket Security API token bridge for the Trusted Publisher extension',
    name: HOST_NAME,
    path: '/tmp/wrapper.sh',
    type: 'stdio',
  })
})

test('chromeManifestDirs resolves platform-specific host directories', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-dirs-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
  resetMocks(tmpDir)

  mockState.platform = 'darwin'
  assert.deepEqual(chromeManifestDirs(), [
    path.join(
      tmpDir,
      'Library',
      'Application Support',
      'Google',
      'Chrome',
      'NativeMessagingHosts',
    ),
    path.join(
      tmpDir,
      'Library',
      'Application Support',
      'Chromium',
      'NativeMessagingHosts',
    ),
  ])

  mockState.platform = 'win32'
  mockState.env = { APPDATA: path.join(tmpDir, 'CustomAppData') }
  assert.deepEqual(chromeManifestDirs(), [
    path.join(
      tmpDir,
      'CustomAppData',
      'Google',
      'Chrome',
      'User Data',
      'NativeMessagingHosts',
    ),
  ])

  mockState.env = {}
  assert.deepEqual(chromeManifestDirs(), [
    path.join(
      tmpDir,
      'AppData',
      'Roaming',
      'Google',
      'Chrome',
      'User Data',
      'NativeMessagingHosts',
    ),
  ])

  mockState.platform = 'linux'
  mockState.env = { XDG_CONFIG_HOME: path.join(tmpDir, 'xdg-cfg') }
  assert.deepEqual(chromeManifestDirs(), [
    path.join(tmpDir, 'xdg-cfg', 'google-chrome', 'NativeMessagingHosts'),
    path.join(tmpDir, 'xdg-cfg', 'chromium', 'NativeMessagingHosts'),
  ])

  mockState.env = {}
  assert.deepEqual(chromeManifestDirs(), [
    path.join(tmpDir, '.config', 'google-chrome', 'NativeMessagingHosts'),
    path.join(tmpDir, '.config', 'chromium', 'NativeMessagingHosts'),
  ])
})

test('installNativeHost validates origins and host entry point existence', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-validate-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
  resetMocks(tmpDir)

  assert.throws(
    () =>
      installNativeHost({
        allowedOrigins: ['*'],
        production: true,
        wrapperDir: tmpDir,
      }),
    /production mode rejects allowedOrigins '\*'/,
  )

  assert.throws(
    () =>
      installNativeHost({
        allowedOrigins: [],
        wrapperDir: tmpDir,
      }),
    /allowedOrigins must contain at least one origin/,
  )

  mockState.existsSyncOverride = () => false
  assert.throws(
    () =>
      installNativeHost({
        allowedOrigins: ['chrome-extension://id/'],
        wrapperDir: tmpDir,
      }),
    /Native messaging host entry point is missing:/,
  )
})

test('installNativeHost installs POSIX shell wrapper and Chrome/Chromium manifests', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-posix-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
  resetMocks(tmpDir)

  mockState.platform = 'darwin'
  mockState.execPath = '/tmp/my "node"/bin/node'
  const wrapperDir = path.join(tmpDir, 'wrappers')

  const result = installNativeHost({
    allowedOrigins: ['chrome-extension://abcdef/'],
    wrapperDir,
  })

  assert.equal(result.wrapperPath, path.join(wrapperDir, `${HOST_NAME}.sh`))
  const wrapperContent = readFileSync(result.wrapperPath, 'utf8')
  assert.match(
    wrapperContent,
    /^#!\/bin\/sh\nexec "\/tmp\/my \\"node\\"\/bin\/node" "/,
  )
  assert.equal(statSync(result.wrapperPath).mode & 0o777, 0o755)
  assert.equal(result.manifestPaths.length, 2)
  for (const manifestPath of result.manifestPaths) {
    assert.equal(existsSync(manifestPath), true)
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      allowed_origins: string[]
      path: string
    }
    assert.equal(parsed.path, result.wrapperPath)
    assert.deepEqual(parsed.allowed_origins, ['chrome-extension://abcdef/'])
  }
  assert.equal(mockState.spawnSyncCalls.length, 0)
})

test('installNativeHost installs Windows .cmd wrapper and registers HKCU key', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-win32-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
  resetMocks(tmpDir)

  mockState.platform = 'win32'
  mockState.env = { APPDATA: path.join(tmpDir, 'AppData') }
  mockState.execPath = 'C:\\Program Files\\nodejs\\node.exe'
  const wrapperDir = path.join(tmpDir, 'win-wrappers')

  const result = installNativeHost({
    allowedOrigins: ['*'],
    wrapperDir,
  })

  assert.equal(result.wrapperPath, path.join(wrapperDir, `${HOST_NAME}.cmd`))
  const wrapperContent = readFileSync(result.wrapperPath, 'utf8')
  assert.match(
    wrapperContent,
    /^@echo off\r\n"C:\\Program Files\\nodejs\\node\.exe" "/,
  )
  assert.equal(result.manifestPaths.length, 1)
  assert.equal(existsSync(result.manifestPaths[0]!), true)
  assert.deepEqual(mockState.spawnSyncCalls, [
    {
      args: [
        'add',
        `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        result.manifestPaths[0]!,
        '/f',
      ],
      command: 'reg',
      options: { stdio: 'ignore' },
    },
  ])
})

test('installNativeHost defaults wrapperDir to moduleDirectory when omitted', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nm-default-dir-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
  resetMocks(tmpDir)

  const redirectedWrapperDir = path.join(tmpDir, 'redirected-module-dir')
  mockState.platform = 'linux'
  mockState.env = { XDG_CONFIG_HOME: path.join(tmpDir, 'xdg') }
  mockState.redirectFromDir = MODULE_DIR
  mockState.redirectToDir = redirectedWrapperDir

  const result = installNativeHost({
    allowedOrigins: ['chrome-extension://xyz/'],
  })

  assert.equal(result.wrapperPath, path.join(MODULE_DIR, `${HOST_NAME}.sh`))
  assert.equal(
    existsSync(path.join(redirectedWrapperDir, `${HOST_NAME}.sh`)),
    true,
  )
  assert.equal(result.manifestPaths.length, 2)
})
