import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SnapshotRestoreOutcome } from '../../../../../../.vowen/scripts/setup/security/lib/ghcr-snapshots.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-zizmor-test-'))
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const ZIZMOR_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/security/lib/zizmor.mts'),
).href
const SAFE_FS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fs/safe.mts')).href

interface MockState {
  checkZizmorVersionHandler: (binPath: string) => Promise<boolean>
  downloadBinaryHandler: (options: Record<string, unknown>) => Promise<{
    binaryPath: string
    downloaded: boolean
    integrity: string
  }>
  failSafeDelete: boolean
  isGhAsset: boolean
  isWin32: boolean
  logs: Array<{ level: string; message: string }>
  managedPath: string
  platformEntry: { asset: string; integrity: string } | undefined
  platformKey: string
  snapshotResult: SnapshotRestoreOutcome
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    exitCode: number
    stdout: string
    stderr: string
  }>
  whichResult: string | null
  zizmorConfig: {
    version: string
    repository?: string | undefined
    platforms: Record<string, { asset: string; integrity: string }>
  }
}

const MOCK_KEY = Symbol.for('vowen.test.zizmorMocks')
const mockState: MockState = {
  checkZizmorVersionHandler: async () => true,
  downloadBinaryHandler: async () => ({
    binaryPath: path.join(tempRoot, 'dlx', 'zizmor.tar.gz'),
    downloaded: true,
    integrity: 'sha512-abc',
  }),
  failSafeDelete: false,
  isGhAsset: true,
  isWin32: false,
  logs: [],
  managedPath: path.join(tempRoot, 'rack', 'zizmor'),
  platformEntry: {
    asset: 'zizmor-aarch64-apple-darwin.tar.gz',
    integrity: 'sha512-abc',
  },
  platformKey: 'darwin-arm64',
  snapshotResult: { reason: 'test-disabled', state: 'disabled' },
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  }),
  whichResult: null,
  zizmorConfig: {
    version: '1.32.0',
    repository: 'github:zizmorcore/zizmor',
    platforms: {},
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:zizmor-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function isWin32() { return state.isWin32 }
        `,
      }
    }
    if (url === 'mock:zizmor-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function whichSync() { return state.whichResult }
        `,
      }
    }
    if (url === 'mock:zizmor-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function downloadBinary(options) {
            return state.downloadBinaryHandler(options)
          }
          export function errorMessage(err) {
            return err instanceof Error ? err.message : String(err)
          }
        `,
      }
    }
    if (url === 'mock:zizmor-safe-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { safeDelete as realSafeDelete } from ${JSON.stringify(SAFE_FS_URL)}
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export async function safeDelete(target, options) {
            if (state.failSafeDelete) {
              await realSafeDelete(target, options)
              throw new Error('EPERM')
            }
            return realSafeDelete(target, options)
          }
        `,
      }
    }
    if (url === 'mock:zizmor-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function getScriptLogger() {
            return {
              info: m => state.logs.push({ level: 'info', message: String(m) }),
              log: m => state.logs.push({ level: 'log', message: String(m) }),
              warn: m => state.logs.push({ level: 'warn', message: String(m) }),
              error: m => state.logs.push({ level: 'error', message: String(m) }),
              fail: m => state.logs.push({ level: 'fail', message: String(m) }),
            }
          }
        `,
      }
    }
    if (url === 'mock:zizmor-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:zizmor-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function checkZizmorVersion(binPath) {
            return state.checkZizmorVersionHandler(binPath)
          }
          export function releaseTag(version) {
            return version.startsWith('v') ? version : 'v' + version
          }
          export function resolvePlatformEntry() {
            return { entry: state.platformEntry, platformKey: state.platformKey }
          }
        `,
      }
    }
    if (url === 'mock:zizmor-tool-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export const ZIZMOR = new Proxy({}, {
            get(_t, prop) { return state.zizmorConfig[prop] },
            has(_t, prop) { return prop in state.zizmorConfig },
            ownKeys() { return Reflect.ownKeys(state.zizmorConfig) },
            getOwnPropertyDescriptor(_t, prop) {
              return Reflect.getOwnPropertyDescriptor(state.zizmorConfig, prop)
            },
          })
        `,
      }
    }
    if (url === 'mock:zizmor-managed-scanners') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function managedZizmorPath() { return state.managedPath }
        `,
      }
    }
    if (url === 'mock:zizmor-schema') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export function isGhAssetOrigin() { return state.isGhAsset }
        `,
      }
    }
    if (url === 'mock:zizmor-ghcr-snapshots') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.zizmorMocks')]
          export async function restoreSnapshotArchive() {
            return state.snapshotResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.split('?')[0] === ZIZMOR_URL) {
      const map: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:zizmor-platform',
        './executable.mts': 'mock:zizmor-executable',
        './local-helpers.mts': 'mock:zizmor-local-helpers',
        '../../../fs/safe.mts': 'mock:zizmor-safe-fs',
        '../../../process/script-output.mts': 'mock:zizmor-logger',
        './child-process.mts': 'mock:zizmor-child-process',
        './installers.mts': 'mock:zizmor-installers',
        './tool-config.mts': 'mock:zizmor-tool-config',
        './managed-scanners.mts': 'mock:zizmor-managed-scanners',
        '../../../lib/external-tools-schema.mts': 'mock:zizmor-schema',
        './ghcr-snapshots.mts': 'mock:zizmor-ghcr-snapshots',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runSetupZizmor } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/zizmor.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(caseName: string): string {
  const caseDir = path.join(tempRoot, caseName)
  mkdirSync(caseDir, { recursive: true })
  mockState.checkZizmorVersionHandler = async () => true
  mockState.downloadBinaryHandler = async () => ({
    binaryPath: path.join(caseDir, 'dlx', 'zizmor.tar.gz'),
    downloaded: true,
    integrity: 'sha512-abc',
  })
  mockState.failSafeDelete = false
  mockState.isGhAsset = true
  mockState.isWin32 = false
  mockState.logs.length = 0
  mockState.managedPath = path.join(caseDir, 'rack', 'zizmor')
  mockState.platformEntry = {
    asset: 'zizmor-aarch64-apple-darwin.tar.gz',
    integrity: 'sha512-abc',
  }
  mockState.platformKey = 'darwin-arm64'
  mockState.snapshotResult = { reason: 'test-disabled', state: 'disabled' }
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
  mockState.whichResult = null
  mockState.zizmorConfig = {
    version: '1.32.0',
    repository: 'github:zizmorcore/zizmor',
    platforms: {},
  }
  return caseDir
}

test('runSetupZizmor activates system PATH binary when version matches', async () => {
  const caseDir = resetMocks('path-match')
  const sysBin = path.join(caseDir, 'bin', 'zizmor')
  mkdirSync(path.dirname(sysBin), { recursive: true })
  writeFileSync(sysBin, 'zizmor-bin', 'utf8')
  mockState.whichResult = sysBin

  assert.equal(await runSetupZizmor(), true)
  assert.equal(existsSync(mockState.managedPath), true)
  assert.equal(readFileSync(mockState.managedPath, 'utf8'), 'zizmor-bin')
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes(`Found on PATH: ${sysBin}`),
    ),
  )

  // Also covers source === managed branch in activateZizmor
  mockState.whichResult = mockState.managedPath
  assert.equal(await runSetupZizmor(), true)
})

test('runSetupZizmor throws if managed binary fails version verification', async () => {
  const caseDir = resetMocks('activate-fail')
  const sysBin = path.join(caseDir, 'zizmor')
  writeFileSync(sysBin, 'zizmor-bin', 'utf8')
  mockState.whichResult = sysBin
  mockState.checkZizmorVersionHandler = async binPath => binPath === sysBin

  await assert.rejects(
    () => runSetupZizmor(),
    /Managed zizmor failed version verification/,
  )
})

test('runSetupZizmor returns false when origin is not gh-asset', async () => {
  const caseDir = resetMocks('bad-origin')
  const sysBin = path.join(caseDir, 'old-zizmor')
  writeFileSync(sysBin, 'old', 'utf8')
  mockState.whichResult = sysBin
  mockState.checkZizmorVersionHandler = async () => false
  mockState.isGhAsset = false

  assert.equal(await runSetupZizmor(), false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('Found on PATH but wrong version'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('expected gh-asset origin in external-tools.json'),
    ),
  )
})

test('runSetupZizmor throws on unsupported platform', async () => {
  resetMocks('unsupported-platform')
  mockState.platformEntry = undefined
  mockState.platformKey = 'freebsd-x64'

  await assert.rejects(
    () => runSetupZizmor(),
    /Unsupported platform: freebsd-x64/,
  )
})

test('runSetupZizmor uses cached extracted binary without spawning extractor', async () => {
  const caseDir = resetMocks('cached-bin')
  const dlxDir = path.join(caseDir, 'dlx')
  mkdirSync(dlxDir, { recursive: true })
  const archivePath = path.join(dlxDir, 'zizmor.tar.gz')
  const cachedBin = path.join(dlxDir, 'zizmor')
  writeFileSync(archivePath, 'archive', 'utf8')
  writeFileSync(cachedBin, 'cached-zizmor', 'utf8')

  mockState.downloadBinaryHandler = async () => ({
    binaryPath: archivePath,
    downloaded: false,
    integrity: 'sha512-abc',
  })

  assert.equal(await runSetupZizmor(), true)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes(`Using cached archive: ${archivePath}`),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes(`Cached: ${cachedBin}`),
    ),
  )
})

test('runSetupZizmor extracts tar.gz archive and logs cleanup warning if delete fails', async () => {
  const caseDir = resetMocks('extract-tar')
  const dlxDir = path.join(caseDir, 'dlx')
  mkdirSync(dlxDir, { recursive: true })
  const archivePath = path.join(dlxDir, 'zizmor.tar.gz')
  writeFileSync(archivePath, 'archive', 'utf8')
  mockState.zizmorConfig = { version: '1.32.0', platforms: {} }
  mockState.failSafeDelete = true
  mockState.downloadBinaryHandler = async () => ({
    binaryPath: archivePath,
    downloaded: true,
    integrity: 'sha512-abc',
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'tar')
    const extractDir = args[3]!
    writeFileSync(path.join(extractDir, 'zizmor'), 'extracted-tar-bin', 'utf8')
    return { code: 0, exitCode: 0, stdout: '', stderr: '' }
  }

  assert.equal(await runSetupZizmor(), true)
  assert.equal(readFileSync(mockState.managedPath, 'utf8'), 'extracted-tar-bin')
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('cleanup of extract dir failed'),
    ),
  )
})

test('runSetupZizmor extracts zip archive on win32 and throws when binary is missing', async () => {
  const caseDir = resetMocks('extract-zip')
  const dlxDir = path.join(caseDir, 'dlx')
  mkdirSync(dlxDir, { recursive: true })
  const archivePath = path.join(dlxDir, 'zizmor.zip')
  writeFileSync(archivePath, 'zip', 'utf8')
  mockState.isWin32 = true
  mockState.managedPath = path.join(caseDir, 'rack', 'zizmor.exe')
  mockState.platformEntry = {
    asset: 'zizmor-x86_64-pc-windows-msvc.zip',
    integrity: 'sha512-abc',
  }
  mockState.platformKey = 'win32-x64'
  mockState.downloadBinaryHandler = async () => ({
    binaryPath: archivePath,
    downloaded: true,
    integrity: 'sha512-abc',
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'powershell')
    const cmdArg = args[2]!
    const match = /-DestinationPath '([^']+)'/.exec(cmdArg)
    assert.ok(match)
    writeFileSync(path.join(match[1]!, 'zizmor.exe'), 'win-bin', 'utf8')
    return { code: 0, exitCode: 0, stdout: '', stderr: '' }
  }

  assert.equal(await runSetupZizmor(), true)
  assert.equal(readFileSync(mockState.managedPath, 'utf8'), 'win-bin')

  // Missing extracted binary throws
  const caseDir2 = resetMocks('extract-missing')
  const dlxDir2 = path.join(caseDir2, 'dlx')
  mkdirSync(dlxDir2, { recursive: true })
  const archivePath2 = path.join(dlxDir2, 'zizmor.tar.gz')
  writeFileSync(archivePath2, 'archive', 'utf8')
  mockState.downloadBinaryHandler = async () => ({
    binaryPath: archivePath2,
    downloaded: true,
    integrity: 'sha512-abc',
  })
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
  await assert.rejects(
    () => runSetupZizmor(),
    /Binary not found after extraction/,
  )
})

test('runSetupZizmor handles corrupt, restored, and unavailable GHCR snapshots', async () => {
  // 1. Corrupt snapshot throws fail-closed error.
  resetMocks('snapshot-corrupt')
  mockState.snapshotResult = {
    actual: 'aaaa',
    expected: 'bbbb',
    state: 'corrupt',
  }
  await assert.rejects(
    () => runSetupZizmor(),
    /zizmor snapshot SHA-256 mismatch: expected bbbb, got aaaa/,
  )

  // 2. Restored snapshot with commit extracts and activates binary.
  const caseDir = resetMocks('snapshot-restored-commit')
  const snapDir = path.join(caseDir, 'snap')
  mkdirSync(snapDir, { recursive: true })
  const archivePath = path.join(snapDir, 'zizmor-darwin-arm64.tar.gz')
  writeFileSync(archivePath, 'tar-bytes', 'utf8')
  mockState.snapshotResult = {
    archivePath,
    cached: false,
    commit: '9c2ceb0e1fc21e88603e3af80f1e881e6d5b34bb',
    sha256: 'a'.repeat(64),
    state: 'restored',
  }
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'tar')
    writeFileSync(path.join(args[3]!, 'zizmor'), 'snapshot-bin', 'utf8')
    return { code: 0, exitCode: 0, stdout: '', stderr: '' }
  }
  assert.equal(await runSetupZizmor(), true)
  assert.equal(readFileSync(mockState.managedPath, 'utf8'), 'snapshot-bin')
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message === 'Using pre-built zizmor snapshot (9c2ceb0e)',
    ),
  )

  // 3. Restored snapshot without commit omits commit suffix in log.
  const caseDir2 = resetMocks('snapshot-restored-nocommit')
  const snapDir2 = path.join(caseDir2, 'snap')
  mkdirSync(snapDir2, { recursive: true })
  const archivePath2 = path.join(snapDir2, 'zizmor-darwin-arm64.tar.gz')
  writeFileSync(archivePath2, 'tar-bytes', 'utf8')
  mockState.snapshotResult = {
    archivePath: archivePath2,
    cached: true,
    sha256: 'b'.repeat(64),
    state: 'restored',
  }
  mockState.spawnHandler = async (_command, args) => {
    writeFileSync(path.join(args[3]!, 'zizmor'), 'snapshot-bin-2', 'utf8')
    return { code: 0, exitCode: 0, stdout: '', stderr: '' }
  }
  assert.equal(await runSetupZizmor(), true)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message === 'Using pre-built zizmor snapshot',
    ),
  )

  // 4. Unavailable snapshot logs reason and falls back to PATH / download.
  const caseDir3 = resetMocks('snapshot-unavailable')
  const sysBin = path.join(caseDir3, 'zizmor')
  writeFileSync(sysBin, 'path-bin', 'utf8')
  mockState.whichResult = sysBin
  mockState.snapshotResult = {
    reason: 'GHCR returned HTTP 404',
    state: 'unavailable',
  }
  assert.equal(await runSetupZizmor(), true)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message ===
          'GHCR zizmor snapshot unavailable (GHCR returned HTTP 404); falling back.',
    ),
  )
})
