import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ToolEntry } from '../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts'

interface LogEntry {
  args: unknown[]
  level: 'error' | 'log' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface GitHubReleaseMockState {
  downloadHandler: (opts: {
    integrity?: string
    name: string
    url: string
  }) => Promise<{ binaryPath: string; downloaded: boolean }>
  failSafeDelete: boolean
  isWin32: boolean
  logs: LogEntry[]
  platformResolution: {
    entry: { asset: string; integrity?: string } | undefined
    platformKey: string
  }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    exitCode: number
    stderr: string
    stdout: string
  }>
  whichResult: string | null
}

const STATE_KEY = Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')
const mockState: GitHubReleaseMockState = {
  downloadHandler: async () => {
    throw new Error('downloadHandler not configured')
  },
  failSafeDelete: false,
  isWin32: false,
  logs: [],
  platformResolution: {
    entry: undefined,
    platformKey: 'darwin-arm64',
  },
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  whichResult: null,
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ghr-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export function isWin32() {
            return state.isWin32
          }
        `,
      }
    }
    if (url === 'mock:ghr-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { errorMessage } from '${new URL('../../../../../../.vowen/scripts/errors/message.mts', import.meta.url).href}'
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export { errorMessage }
          export async function downloadBinary(opts) {
            return state.downloadHandler(opts)
          }
        `,
      }
    }
    if (url === 'mock:ghr-safe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { safeDelete as realSafeDelete } from '${new URL('../../../../../../.vowen/scripts/fs/safe.mts', import.meta.url).href}'
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export async function safeDelete(target, options) {
            if (state.failSafeDelete) {
              throw new Error('mock cleanup error')
            }
            return realSafeDelete(target, options)
          }
        `,
      }
    }
    if (url === 'mock:ghr-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export function getScriptLogger() {
            return {
              log: (message, ...args) => state.logs.push({ level: 'log', message: String(message), args }),
              warn: (message, ...args) => state.logs.push({ level: 'warn', message: String(message), args }),
              error: (message, ...args) => state.logs.push({ level: 'error', message: String(message), args }),
              success: (message, ...args) => state.logs.push({ level: 'success', message: String(message), args }),
            }
          }
        `,
      }
    }
    if (url === 'mock:ghr-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export function whichSync() {
            return state.whichResult
          }
        `,
      }
    }
    if (url === 'mock:ghr-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ghr-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityGithubReleaseMocks')]
          export function releaseTag(version) {
            return version.startsWith('v') ? version : 'v' + version
          }
          export function resolvePlatformEntry() {
            return state.platformResolution
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/github-release.mts',
      )
    ) {
      const map: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:ghr-platform',
        './local-helpers.mts': 'mock:ghr-local-helpers',
        '../../../fs/safe.mts': 'mock:ghr-safe',
        '../../../process/script-output.mts': 'mock:ghr-logger',
        './executable.mts': 'mock:ghr-executable',
        './child-process.mts': 'mock:ghr-child-process',
        './installers.mts': 'mock:ghr-installers',
      }
      if (Object.hasOwn(map, specifier)) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runInstallGitHubReleaseTool, runInstallGitHubReleaseToolWithTag } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/github-release.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.downloadHandler = async () => {
    throw new Error('downloadHandler not configured')
  }
  mockState.failSafeDelete = false
  mockState.isWin32 = false
  mockState.logs.length = 0
  mockState.platformResolution = {
    entry: undefined,
    platformKey: 'darwin-arm64',
  }
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
  mockState.whichResult = null
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-release-'))
  t.after(() => {
    resetMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function ghTool(overrides: Record<string, unknown> = {}): ToolEntry {
  return {
    origin: 'gh-asset',
    platforms: {
      'darwin-arm64': {
        asset: 'tool-darwin.tar.gz',
        integrity: 'sha256-abc=',
      },
    },
    repository: 'github:owner/repo',
    version: '1.2.3',
    ...overrides,
  } as unknown as ToolEntry
}

test('runInstallGitHubReleaseTool rejects non-gh-asset origin and unsupported platform', async t => {
  resetMocks()
  makeTempDir(t)

  const badOriginOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'mytool',
    displayName: 'MyTool',
    finalBinaryName: 'mytool',
    name: 'mytool',
    tool: { origin: 'npm', package: 'mytool', version: '1.0.0' } as ToolEntry,
  })
  assert.equal(badOriginOk, false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' && l.message.includes('expected gh-asset origin'),
    ),
  )

  mockState.logs.length = 0
  mockState.platformResolution = {
    entry: undefined,
    platformKey: 'freebsd-x64',
  }
  const unsupportedOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'mytool',
    displayName: 'MyTool',
    finalBinaryName: 'mytool',
    name: 'mytool',
    tool: ghTool(),
  })
  assert.equal(unsupportedOk, false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('unsupported platform freebsd-x64'),
    ),
  )
})

test('runInstallGitHubReleaseTool returns early on PATH hit unless skipSystemPathCheck is set', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  mockState.whichResult = '/usr/local/bin/mytool'

  const pathHitOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'mytool',
    displayName: 'MyTool',
    finalBinaryName: 'mytool',
    name: 'mytool',
    tool: ghTool(),
  })
  assert.equal(pathHitOk, true)
  assert.ok(
    mockState.logs.some(
      l => l.message === 'Found on PATH: /usr/local/bin/mytool',
    ),
  )

  // Now skipSystemPathCheck bypasses PATH check and installs a bare binary to installDir
  mockState.logs.length = 0
  const dlDir = path.join(dir, 'dl')
  const installDir = path.join(dir, 'custom-install')
  mkdirSync(dlDir, { recursive: true })
  const dlPath = path.join(dlDir, 'opengrep-osx')
  writeFileSync(dlPath, '#!/bin/sh\necho ok\n')
  chmodSync(dlPath, 0o644)

  mockState.platformResolution = {
    entry: { asset: 'opengrep-osx', integrity: 'sha256-bare=' },
    platformKey: 'darwin-arm64',
  }
  let capturedUrl = ''
  mockState.downloadHandler = async opts => {
    capturedUrl = opts.url
    return { binaryPath: dlPath, downloaded: true }
  }

  const ok = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'opengrep-osx',
    displayName: 'Opengrep',
    finalBinaryName: 'opengrep',
    installDir,
    name: 'opengrep',
    skipSystemPathCheck: true,
    tool: ghTool({ repository: undefined, version: undefined }),
  })
  assert.equal(ok, true)
  assert.equal(
    capturedUrl,
    'https://github.com//releases/download/v/opengrep-osx',
  )
  const installedPath = path.join(installDir, 'opengrep')
  assert.equal(readFileSync(installedPath, 'utf8'), '#!/bin/sh\necho ok\n')
  assert.equal(statSync(installedPath).mode & 0o755, 0o755)
  assert.ok(
    mockState.logs.some(
      l => l.message === 'Download complete, checksum verified.',
    ),
  )
  assert.ok(
    mockState.logs.some(l => l.message === `Installed to ${installedPath}`),
  )

  // Second run sees cached final binary
  mockState.logs.length = 0
  mockState.downloadHandler = async () => ({
    binaryPath: dlPath,
    downloaded: false,
  })
  const cachedOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'opengrep-osx',
    displayName: 'Opengrep',
    finalBinaryName: 'opengrep',
    installDir,
    name: 'opengrep',
    skipSystemPathCheck: true,
    tool: ghTool(),
  })
  assert.equal(cachedOk, true)
  assert.ok(mockState.logs.some(l => l.message === `Using cached: ${dlPath}`))
  assert.ok(mockState.logs.some(l => l.message === `Cached: ${installedPath}`))
})

test('runInstallGitHubReleaseTool extracts .tar.gz and .zip archives on POSIX and Windows', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  // 1. .tar.gz with pathInArchive
  const tarArchive = path.join(dir, 'dl-tar', 'tool.tar.gz')
  mkdirSync(path.dirname(tarArchive), { recursive: true })
  writeFileSync(tarArchive, 'tar-bytes')
  mockState.platformResolution = {
    entry: { asset: 'tool.tar.gz', integrity: 'sha256-tar=' },
    platformKey: 'darwin-arm64',
  }
  mockState.downloadHandler = async () => ({
    binaryPath: tarArchive,
    downloaded: false,
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'tar')
    const extractDir = args[3]!
    const nested = path.join(extractDir, 'sub', 'dir')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'rawbin'), 'binary-from-tar')
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }

  const tarOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'rawbin',
    displayName: 'TarTool',
    finalBinaryName: 'finalbin',
    name: 'tartool',
    pathInArchive: 'sub/dir',
    tool: ghTool(),
  })
  assert.equal(tarOk, true)
  const tarFinal = path.join(path.dirname(tarArchive), 'finalbin')
  assert.equal(readFileSync(tarFinal, 'utf8'), 'binary-from-tar')

  // 2. .zip on POSIX (unzip)
  resetMocks()
  const zipArchive = path.join(dir, 'dl-zip', 'tool.zip')
  mkdirSync(path.dirname(zipArchive), { recursive: true })
  writeFileSync(zipArchive, 'zip-bytes')
  mockState.platformResolution = {
    entry: { asset: 'tool.zip', integrity: 'sha256-zip=' },
    platformKey: 'darwin-arm64',
  }
  mockState.downloadHandler = async () => ({
    binaryPath: zipArchive,
    downloaded: true,
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'unzip')
    const extractDir = args[3]!
    writeFileSync(path.join(extractDir, 'zipbin'), 'binary-from-zip')
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }

  const zipOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'zipbin',
    displayName: 'ZipTool',
    finalBinaryName: 'zipbin',
    name: 'ziptool',
    tool: ghTool(),
  })
  assert.equal(zipOk, true)
  assert.equal(
    readFileSync(path.join(path.dirname(zipArchive), 'zipbin'), 'utf8'),
    'binary-from-zip',
  )

  // 3. .zip on Windows (powershell Expand-Archive) + .exe extension
  resetMocks()
  mockState.isWin32 = true
  const winArchive = path.join(dir, 'dl-win', 'tool.zip')
  mkdirSync(path.dirname(winArchive), { recursive: true })
  writeFileSync(winArchive, 'win-zip-bytes')
  mockState.platformResolution = {
    entry: { asset: 'tool.zip', integrity: 'sha256-win=' },
    platformKey: 'win32-x64',
  }
  mockState.downloadHandler = async () => ({
    binaryPath: winArchive,
    downloaded: true,
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'powershell')
    const psScript = args[2]!
    const match = /-DestinationPath '([^']+)'/.exec(psScript)
    assert.ok(match)
    writeFileSync(path.join(match[1]!, 'winbin.exe'), 'binary-from-win-zip')
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }

  const winOk = await runInstallGitHubReleaseTool({
    binaryNameInArchive: 'winbin',
    displayName: 'WinTool',
    finalBinaryName: 'winbin',
    name: 'wintool',
    tool: ghTool(),
  })
  assert.equal(winOk, true)
  assert.equal(
    readFileSync(path.join(path.dirname(winArchive), 'winbin.exe'), 'utf8'),
    'binary-from-win-zip',
  )
})

test('extractReleaseBinary throws when binary is missing and warns if cleanup fails', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const tarArchive = path.join(dir, 'dl-missing', 'tool.tgz')
  mkdirSync(path.dirname(tarArchive), { recursive: true })
  writeFileSync(tarArchive, 'tgz')
  mockState.platformResolution = {
    entry: { asset: 'tool.tgz', integrity: 'sha256-tgz=' },
    platformKey: 'linux-x64',
  }
  mockState.downloadHandler = async () => ({
    binaryPath: tarArchive,
    downloaded: true,
  })
  mockState.failSafeDelete = true

  await assert.rejects(
    () =>
      runInstallGitHubReleaseTool({
        binaryNameInArchive: 'missingbin',
        displayName: 'MissingTool',
        finalBinaryName: 'missingbin',
        name: 'missingtool',
        tool: ghTool(),
      }),
    /Binary not found after extraction:/,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('cleanup of extract dir failed') &&
        l.message.includes('mock cleanup error'),
    ),
  )
})

test('runInstallGitHubReleaseToolWithTag covers error, PATH hit, unsupported platform, cached, and extraction paths', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  // Non-gh-asset origin
  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: { origin: 'npm', package: 'uv', version: '0.10.11' } as ToolEntry,
    }),
    false,
  )

  // PATH hit
  mockState.whichResult = '/opt/homebrew/bin/uv'
  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: ghTool(),
    }),
    true,
  )
  assert.ok(
    mockState.logs.some(
      l => l.message === 'Found on PATH: /opt/homebrew/bin/uv',
    ),
  )

  // Unsupported platform
  resetMocks()
  mockState.platformResolution = {
    entry: undefined,
    platformKey: 'openbsd-x64',
  }
  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: ghTool(),
    }),
    false,
  )

  // Extract on POSIX (.tar.gz) then cache hit on second run
  resetMocks()
  const archive = path.join(dir, 'uv-dl', 'uv.tar.gz')
  mkdirSync(path.dirname(archive), { recursive: true })
  writeFileSync(archive, 'uv-tar')
  mockState.platformResolution = {
    entry: { asset: 'uv.tar.gz', integrity: 'sha256-uv=' },
    platformKey: 'darwin-arm64',
  }
  let seenUrl = ''
  mockState.downloadHandler = async opts => {
    seenUrl = opts.url
    return { binaryPath: archive, downloaded: true }
  }
  mockState.spawnHandler = async (_command, args) => {
    const extractDir = args[3]!
    writeFileSync(path.join(extractDir, 'uv'), 'uv-binary')
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }

  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: ghTool(),
    }),
    true,
  )
  assert.equal(
    seenUrl,
    'https://github.com/owner/repo/releases/download/0.10.11/uv.tar.gz',
  )
  const uvBin = path.join(path.dirname(archive), 'uv')
  assert.equal(existsSync(uvBin), true)

  // Cache hit + downloaded: false
  mockState.logs.length = 0
  mockState.downloadHandler = async () => ({
    binaryPath: archive,
    downloaded: false,
  })
  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: ghTool(),
    }),
    true,
  )
  assert.ok(mockState.logs.some(l => l.message === `Using cached: ${archive}`))
  assert.ok(mockState.logs.some(l => l.message === `Cached: ${uvBin}`))

  // Windows .zip branch in WithTag
  resetMocks()
  mockState.isWin32 = true
  const winZip = path.join(dir, 'uv-win', 'uv.zip')
  mkdirSync(path.dirname(winZip), { recursive: true })
  writeFileSync(winZip, 'uv-zip')
  mockState.platformResolution = {
    entry: { asset: 'uv.zip', integrity: 'sha256-uv-win=' },
    platformKey: 'win32-x64',
  }
  mockState.downloadHandler = async () => ({
    binaryPath: winZip,
    downloaded: true,
  })
  mockState.spawnHandler = async (command, args) => {
    assert.equal(command, 'powershell')
    const match = /-DestinationPath '([^']+)'/.exec(args[2]!)
    assert.ok(match)
    writeFileSync(path.join(match[1]!, 'uv.exe'), 'uv-win-binary')
    return { code: 0, exitCode: 0, stderr: '', stdout: '' }
  }
  assert.equal(
    await runInstallGitHubReleaseToolWithTag({
      binaryNameInArchive: 'uv',
      displayName: 'uv',
      finalBinaryName: 'uv',
      name: 'uv',
      tag: '0.10.11',
      tool: ghTool(),
    }),
    true,
  )
  assert.equal(existsSync(path.join(path.dirname(winZip), 'uv.exe')), true)
})
