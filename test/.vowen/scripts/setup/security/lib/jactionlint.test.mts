import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

import type { SnapshotRestoreOutcome } from '../../../../../../.vowen/scripts/setup/security/lib/ghcr-snapshots.mts'

interface SpawnResponse {
  code: number
  exitCode: number
  stderr: string
  stdout: string
}

interface JactionlintMockState {
  checkUvResult: boolean
  dlxDir: string
  ensureDlxCalls: number
  errors: string[]
  existsHandler: (target: string) => boolean
  jactionlintTool: { version?: string | undefined }
  logs: string[]
  readFileHandler: (target: string) => string
  snapshotResult: SnapshotRestoreOutcome
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown> | undefined
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown> | undefined,
  ) => Promise<SpawnResponse>
  whichResult: string | null | undefined
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.jactionlintMocks')
const mockState: JactionlintMockState = {
  checkUvResult: true,
  dlxDir: '/tmp/vowen-dlx-default',
  ensureDlxCalls: 0,
  errors: [],
  existsHandler: () => true,
  jactionlintTool: { version: '2.2.0' },
  logs: [],
  readFileHandler: () => 'dependencies = ["jactionlint==2.2.0"]\n',
  snapshotResult: { reason: 'test-disabled', state: 'disabled' },
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  whichResult: '/usr/local/bin/uv',
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:jactionlint-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function ensureDlxDirSync() {
            state.ensureDlxCalls += 1
          }
          export function errorMessage(error) {
            return error instanceof Error ? error.message : String(error)
          }
          export function getVowenDlxDir() {
            return state.dlxDir
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function existsSync(target) {
            return state.existsHandler(target)
          }
          export function readFileSync(target) {
            return state.readFileHandler(target)
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function whichSync() {
            return state.whichResult
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ args, command, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export function getScriptLogger() {
            return {
              error(message) { state.errors.push(String(message)) },
              log(message) { state.logs.push(String(message)) },
            }
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-tool-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export const JACTIONLINT = state.jactionlintTool
        `,
      }
    }
    if (url === 'mock:jactionlint-uv') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export async function checkPinnedUvVersion() {
            return state.checkUvResult
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-ghcr-snapshots') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.jactionlintMocks')]
          export async function restoreSnapshotArchive() {
            return state.snapshotResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/jactionlint.mts',
      )
    ) {
      const mapping: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:jactionlint-platform',
        '../../../process/script-output.mts': 'mock:jactionlint-script-output',
        './child-process.mts': 'mock:jactionlint-child-process',
        './executable.mts': 'mock:jactionlint-executable',
        './ghcr-snapshots.mts': 'mock:jactionlint-ghcr-snapshots',
        './local-helpers.mts': 'mock:jactionlint-local-helpers',
        './tool-config.mts': 'mock:jactionlint-tool-config',
        './uv.mts': 'mock:jactionlint-uv',
        'node:fs': 'mock:jactionlint-fs',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  installedJactionlintMatchesPin,
  jactionlintEnvironmentDir,
  jactionlintProjectDir,
  managedJactionlintBinary,
  projectPinMatchesManifest,
  runSetupJactionlint,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/jactionlint.mts')

after(() => {
  hooks.deregister()
})

describe('jactionlint.mts', () => {
  beforeEach(() => {
    mockState.checkUvResult = true
    mockState.dlxDir = '/tmp/vowen-dlx-default'
    mockState.ensureDlxCalls = 0
    mockState.errors = []
    mockState.existsHandler = () => true
    mockState.jactionlintTool.version = '2.2.0'
    mockState.logs = []
    mockState.readFileHandler = () => 'dependencies = ["jactionlint==2.2.0"]\n'
    mockState.snapshotResult = { reason: 'test-disabled', state: 'disabled' }
    mockState.spawnCalls = []
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    mockState.whichResult = '/usr/local/bin/uv'
    mockState.win32 = false
  })

  it('computes project, environment, and managed binary paths across POSIX and win32', () => {
    assert.equal(
      jactionlintProjectDir().endsWith(
        path.join('.vowen', 'scripts', 'setup', 'security', 'jactionlint'),
      ),
      true,
    )

    mockState.dlxDir = '/tmp/dlx'
    mockState.jactionlintTool.version = '2.2.0'
    assert.equal(
      jactionlintEnvironmentDir(),
      path.join('/tmp/dlx', 'jactionlint', '2.2.0'),
    )

    mockState.win32 = false
    assert.equal(
      managedJactionlintBinary(),
      path.join('/tmp/dlx', 'jactionlint', '2.2.0', 'bin', 'jactionlint'),
    )

    mockState.win32 = true
    assert.equal(
      managedJactionlintBinary(),
      path.join(
        '/tmp/dlx',
        'jactionlint',
        '2.2.0',
        'Scripts',
        'jactionlint.exe',
      ),
    )

    mockState.jactionlintTool.version = undefined
    assert.equal(
      jactionlintEnvironmentDir(),
      path.join('/tmp/dlx', 'jactionlint', ''),
    )
  })

  it('projectPinMatchesManifest compares pyproject pin with expected version', () => {
    assert.equal(
      projectPinMatchesManifest(
        'dependencies = ["jactionlint==2.2.0"]',
        '2.2.0',
      ),
      true,
    )
    assert.equal(
      projectPinMatchesManifest(
        'dependencies = ["jactionlint==2.1.0"]',
        '2.2.0',
      ),
      false,
    )
    assert.equal(
      projectPinMatchesManifest('dependencies = ["ruff==0.1.0"]', '2.2.0'),
      false,
    )
  })

  it('installedJactionlintMatchesPin checks python importlib metadata on POSIX, win32, and errors', async () => {
    mockState.win32 = false
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    assert.equal(
      await installedJactionlintMatchesPin('/dlx/bin/jactionlint', '2.2.0'),
      true,
    )
    assert.equal(
      mockState.spawnCalls[0]?.command,
      path.join('/dlx/bin', 'python'),
    )
    assert.equal(mockState.spawnCalls[0]?.args[2], '2.2.0')

    mockState.win32 = true
    mockState.spawnHandler = async () => ({
      code: 1,
      exitCode: 1,
      stderr: '',
      stdout: '',
    })
    assert.equal(
      await installedJactionlintMatchesPin(
        '/dlx/Scripts/jactionlint.exe',
        '2.2.0',
      ),
      false,
    )
    assert.equal(
      mockState.spawnCalls[1]?.command,
      path.join('/dlx/Scripts', 'python.exe'),
    )

    mockState.spawnHandler = async () => {
      throw new Error('python missing')
    }
    assert.equal(
      await installedJactionlintMatchesPin('/dlx/bin/jactionlint', '2.2.0'),
      false,
    )
  })

  it('runSetupJactionlint fails early when manifest pin, project files, or uv checks fail', async t => {
    const previousUvBin = process.env['VOWEN_TOOL_UV_BIN']
    delete process.env['VOWEN_TOOL_UV_BIN']
    t.after(() => {
      if (previousUvBin === undefined) {
        delete process.env['VOWEN_TOOL_UV_BIN']
      } else {
        process.env['VOWEN_TOOL_UV_BIN'] = previousUvBin
      }
    })

    // 1. Missing version in external-tools.json
    mockState.jactionlintTool.version = undefined
    assert.equal(await runSetupJactionlint(), false)
    assert.match(mockState.errors[0] ?? '', /missing its external-tools\.json/)

    // 2. Missing pyproject.toml
    mockState.jactionlintTool.version = '2.2.0'
    mockState.errors = []
    mockState.existsHandler = target => !target.endsWith('pyproject.toml')
    assert.equal(await runSetupJactionlint(), false)
    assert.match(mockState.errors[0] ?? '', /locked project is incomplete/)

    // 3. Missing uv.lock
    mockState.errors = []
    mockState.existsHandler = target => !target.endsWith('uv.lock')
    assert.equal(await runSetupJactionlint(), false)
    assert.match(mockState.errors[0] ?? '', /locked project is incomplete/)

    // 4. Pin mismatch in pyproject.toml
    mockState.errors = []
    mockState.existsHandler = () => true
    mockState.readFileHandler = () => 'dependencies = ["jactionlint==1.0.0"]\n'
    assert.equal(await runSetupJactionlint(), false)
    assert.match(
      mockState.errors[0] ?? '',
      /project pin does not match external-tools\.json \(2\.2\.0\)/,
    )

    // 5. uv missing on PATH
    mockState.errors = []
    mockState.readFileHandler = () => 'dependencies = ["jactionlint==2.2.0"]\n'
    mockState.whichResult = undefined
    assert.equal(await runSetupJactionlint(), false)
    assert.match(mockState.errors[0] ?? '', /Pinned uv is not on PATH/)

    // 6. uv found on PATH but wrong version
    mockState.errors = []
    mockState.whichResult = '/usr/local/bin/uv'
    mockState.checkUvResult = false
    assert.equal(await runSetupJactionlint(), false)
    assert.match(mockState.errors[0] ?? '', /uv does not match the vowen pin/)
  })

  it('runSetupJactionlint handles uv sync failure, missing binary, pin mismatch, and success', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jactionlint-'))
    t.after(() => rmSync(tempDir, { recursive: true, force: true }))
    mockState.dlxDir = tempDir

    const previousUvBin = process.env['VOWEN_TOOL_UV_BIN']
    process.env['VOWEN_TOOL_UV_BIN'] = '/custom/bin/uv'
    t.after(() => {
      if (previousUvBin === undefined) {
        delete process.env['VOWEN_TOOL_UV_BIN']
      } else {
        process.env['VOWEN_TOOL_UV_BIN'] = previousUvBin
      }
    })

    // 1. uv sync throws
    mockState.spawnHandler = async () => {
      throw new Error('sync exploded')
    }
    assert.equal(await runSetupJactionlint(), false)
    assert.equal(mockState.ensureDlxCalls, 1)
    assert.match(
      mockState.errors[0] ?? '',
      /uv sync --locked failed: sync exploded/,
    )

    // 2. uv sync succeeds with empty stdout, but binary missing afterwards
    mockState.errors = []
    mockState.logs = []
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: '   ',
    })
    mockState.existsHandler = target => !target.endsWith('jactionlint')
    assert.equal(await runSetupJactionlint(), false)
    assert.equal(mockState.logs.length, 0)
    assert.match(mockState.errors[0] ?? '', /jactionlint was not installed at/)

    // 3. uv sync logs stdout, binary exists, but installed pin mismatches
    mockState.errors = []
    mockState.logs = []
    mockState.existsHandler = () => true
    mockState.spawnHandler = async command => {
      if (command === '/custom/bin/uv') {
        return {
          code: 0,
          exitCode: 0,
          stderr: '',
          stdout: 'Resolved 3 packages\n',
        }
      }
      return { code: 1, exitCode: 1, stderr: '', stdout: '' }
    }
    assert.equal(await runSetupJactionlint(), false)
    assert.equal(mockState.logs[0], 'Resolved 3 packages')
    assert.match(
      mockState.errors[0] ?? '',
      /Installed jactionlint does not match version 2\.2\.0/,
    )

    // 4. Full success
    mockState.errors = []
    mockState.logs = []
    mockState.spawnCalls = []
    mockState.spawnHandler = async () => ({
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: 'Synced',
    })
    assert.equal(await runSetupJactionlint(), true)
    assert.equal(mockState.spawnCalls[0]?.command, '/custom/bin/uv')
    const syncEnv = mockState.spawnCalls[0]?.options?.['env'] as Record<
      string,
      string
    >
    assert.equal(syncEnv['UV_CACHE_DIR'], path.join(tempDir, '_uv-cache'))
    assert.equal(
      syncEnv['UV_PROJECT_ENVIRONMENT'],
      path.join(tempDir, 'jactionlint', '2.2.0'),
    )
    assert.equal(
      syncEnv['UV_PYTHON_INSTALL_DIR'],
      path.join(tempDir, '_uv-python'),
    )
    assert.equal(mockState.logs[0], 'Synced')
    assert.match(mockState.logs[1] ?? '', /^jactionlint 2\.2\.0 ready: /)
  })

  it('runSetupJactionlint handles corrupt, restored offline, and offline-fallback GHCR snapshots', async t => {
    const tempDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-jactionlint-snap-'),
    )
    t.after(() => rmSync(tempDir, { force: true, recursive: true }))
    mockState.dlxDir = tempDir

    const previousUvBin = process.env['VOWEN_TOOL_UV_BIN']
    process.env['VOWEN_TOOL_UV_BIN'] = '/custom/bin/uv'
    t.after(() => {
      if (previousUvBin === undefined) {
        delete process.env['VOWEN_TOOL_UV_BIN']
      } else {
        process.env['VOWEN_TOOL_UV_BIN'] = previousUvBin
      }
    })

    // 1. Corrupt snapshot fails closed before spawning uv.
    mockState.snapshotResult = {
      actual: '1111',
      expected: '2222',
      state: 'corrupt',
    }
    assert.equal(await runSetupJactionlint(), false)
    assert.equal(mockState.spawnCalls.length, 0)
    assert.match(
      mockState.errors[0] ?? '',
      /jactionlint snapshot SHA-256 mismatch: expected 2222, got 1111/,
    )

    // 2. Restored snapshot syncs offline with --find-links and skips online sync.
    mockState.errors = []
    mockState.logs = []
    mockState.spawnCalls = []
    mockState.snapshotResult = {
      archivePath: path.join(tempDir, 'wheels', 'jactionlint.whl'),
      cached: true,
      sha256: 'a'.repeat(64),
      state: 'restored',
    }
    mockState.spawnHandler = async command => {
      if (command === '/custom/bin/uv') {
        return {
          code: 0,
          exitCode: 0,
          stderr: '',
          stdout: 'Offline synced\n',
        }
      }
      return { code: 0, exitCode: 0, stderr: '', stdout: '' }
    }
    assert.equal(await runSetupJactionlint(), true)
    assert.equal(mockState.spawnCalls[0]?.command, '/custom/bin/uv')
    assert.ok(mockState.spawnCalls[0]?.args.includes('--offline'))
    assert.ok(mockState.spawnCalls[0]?.args.includes('--find-links'))
    assert.equal(
      mockState.spawnCalls.filter(c => c.command === '/custom/bin/uv').length,
      1,
    )
    assert.equal(mockState.logs[0], 'Offline synced')

    // 3. Restored snapshot where offline sync throws falls back to online PyPI sync.
    mockState.errors = []
    mockState.logs = []
    mockState.spawnCalls = []
    let uvAttempt = 0
    mockState.spawnHandler = async command => {
      if (command === '/custom/bin/uv') {
        uvAttempt += 1
        if (uvAttempt === 1) {
          throw new Error('wheel missing')
        }
        return { code: 0, exitCode: 0, stderr: '', stdout: '' }
      }
      return { code: 0, exitCode: 0, stderr: '', stdout: '' }
    }
    assert.equal(await runSetupJactionlint(), true)
    assert.equal(
      mockState.spawnCalls.filter(c => c.command === '/custom/bin/uv').length,
      2,
    )
    assert.ok(
      mockState.logs.includes(
        'Offline jactionlint snapshot sync failed; falling back to PyPI.',
      ),
    )
  })
})
