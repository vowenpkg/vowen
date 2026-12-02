import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  binary: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface ActionsLockMockState {
  installCalls: Array<Record<string, unknown>>
  installHandler: (config: Record<string, unknown>) => Promise<boolean>
  isGhAsset: boolean
  resolvePlatformHandler: (platforms: Record<string, unknown>) => {
    entry: { asset?: string; integrity?: string } | undefined
    platformKey: string
  }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    binary: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    stderr?: string | undefined
    stdout?: string | undefined
  }>
  successLogs: string[]
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-lock-env-'))
const tempRepoRoot = path.join(tempRoot, 'repo')
const tempCacheDir = path.join(tempRoot, 'cache')
mkdirSync(tempRepoRoot, { recursive: true })
mkdirSync(tempCacheDir, { recursive: true })
spawnSync('git', ['init', '-q'], { cwd: tempRepoRoot })
spawnSync(
  'git',
  ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'],
  { cwd: tempRepoRoot },
)

const MOCK_KEY = Symbol.for('vowen.test.actionsLockMocks')
const mockState: ActionsLockMockState = {
  installCalls: [],
  installHandler: async () => true,
  isGhAsset: true,
  resolvePlatformHandler: () => ({
    entry: undefined,
    platformKey: 'test-platform',
  }),
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  successLogs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:al-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(tempRepoRoot)}
          export const TOOL_CACHE_DIR = ${JSON.stringify(tempCacheDir)}
        `,
      }
    }
    if (url === 'mock:al-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockMocks')]
          export async function spawn(binary, args, options) {
            state.spawnCalls.push({ binary, args, options })
            return state.spawnHandler(binary, args, options)
          }
        `,
      }
    }
    if (url === 'mock:al-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? []
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              success(message) {
                state.successLogs.push(message)
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:al-github-release') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockMocks')]
          export async function runInstallGitHubReleaseTool(config) {
            state.installCalls.push(config)
            return state.installHandler(config)
          }
        `,
      }
    }
    if (url === 'mock:al-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockMocks')]
          export function resolvePlatformEntry(platforms) {
            return state.resolvePlatformHandler(platforms)
          }
        `,
      }
    }
    if (url === 'mock:al-schema') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockMocks')]
          export function isGhAssetOrigin(tool) {
            return state.isGhAsset && tool?.origin === 'gh-asset'
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/workflow/actions-lock/actions-lock.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:al-paths' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:al-child-process' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:al-script-output' }
      }
      if (specifier === '../../setup/security/lib/github-release.mts') {
        return { shortCircuit: true, url: 'mock:al-github-release' }
      }
      if (specifier === '../../setup/security/lib/installers.mts') {
        return { shortCircuit: true, url: 'mock:al-installers' }
      }
      if (specifier === '../../lib/external-tools-schema.mts') {
        return { shortCircuit: true, url: 'mock:al-schema' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  actionsLockBinaryPath,
  actionsLockInstallDir,
  buildActionsLockArgs,
  generateActionsLockForRepository,
  installActionsLockBinary,
  parseActionsLockCliArguments,
  parseActionsLockOptions,
  resolveActionsLockBinary,
  runActionsLock,
  runActionsLockCommand,
  validateActionsLockEnvironment,
  validateWorkflowPaths,
  verifyActionsLockBinary,
} =
  await import('../../../../../.vowen/scripts/workflow/actions-lock/actions-lock.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.installCalls.length = 0
  mockState.installHandler = async () => true
  mockState.isGhAsset = true
  mockState.resolvePlatformHandler = () => ({
    entry: undefined,
    platformKey: 'test-platform',
  })
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
  mockState.successLogs.length = 0
}

function sriSha512(content: string | Buffer): string {
  const digest = crypto.createHash('sha512').update(content).digest('base64')
  return `sha512-${digest}`
}

test('path helpers, arg builder, option parsers, and path/env validators', () => {
  const dir = actionsLockInstallDir('/cache', '0.4.1')
  assert.equal(dir, path.join('/cache', 'gh-actions-lock', '0.4.1'))
  assert.equal(
    actionsLockBinaryPath(dir, 'win32'),
    path.join(dir, 'socket-gh-actions-lock-0.4.1.exe'),
  )
  assert.equal(
    actionsLockBinaryPath(dir, 'linux'),
    path.join(dir, 'socket-gh-actions-lock-0.4.1'),
  )

  assert.deepEqual(buildActionsLockArgs('generate', []), [
    '--no-narrow',
    '--no-interactive',
  ])
  assert.deepEqual(
    buildActionsLockArgs('generate', ['.github/workflows/ci.yaml'], {
      json: true,
    }),
    [
      '--no-narrow',
      '--no-interactive',
      '--json',
      '--',
      '.github/workflows/ci.yaml',
    ],
  )

  validateWorkflowPaths([
    '.github/workflows/ci.yml',
    '.github\\workflows\\release.yaml',
  ])
  assert.throws(
    () => validateWorkflowPaths(['.github/actions/local/action.yml']),
    /Invalid workflow path/,
  )

  assert.throws(
    () =>
      validateActionsLockEnvironment({
        ghHost: undefined,
        originUrl: 'https://github.com/owner/repo.git',
        workflowsDir: '/tmp/workflows',
      }),
    /Workflow directory override is not supported/,
  )
  assert.throws(
    () =>
      validateActionsLockEnvironment({
        ghHost: 'github.example.com',
        originUrl: 'https://github.com/owner/repo.git',
        workflowsDir: undefined,
      }),
    /GitHub host override is not supported/,
  )
  assert.throws(
    () =>
      validateActionsLockEnvironment({
        ghHost: 'github.com',
        originUrl: 'https://gitlab.com/owner/repo.git',
        workflowsDir: undefined,
      }),
    /Repository origin host is not supported/,
  )
  assert.throws(
    () =>
      validateActionsLockEnvironment({
        ghHost: undefined,
        originUrl: undefined,
        workflowsDir: undefined,
      }),
    /Repository origin host is not supported/,
  )
  validateActionsLockEnvironment({
    ghHost: 'github.com',
    originUrl: 'git@github.com:owner/repo.git',
    workflowsDir: undefined,
  })
  validateActionsLockEnvironment({
    ghHost: undefined,
    originUrl: 'ssh://git@github.com/owner/repo.git',
    workflowsDir: undefined,
  })

  assert.deepEqual(parseActionsLockCliArguments(['--json', 'a.yml']), {
    args: ['a.yml'],
    json: true,
  })
  assert.deepEqual(parseActionsLockOptions('doctor', []), {
    json: false,
    mode: 'doctor',
    workflowPaths: [],
  })
  assert.deepEqual(
    parseActionsLockOptions('generate', ['.github/workflows/ci.yml'], {
      json: true,
    }),
    {
      json: true,
      mode: 'generate',
      workflowPaths: ['.github/workflows/ci.yml'],
    },
  )
  assert.throws(
    () => parseActionsLockOptions('doctor', ['.github/workflows/ci.yml']),
    /Mode does not accept workflow paths/,
  )
  assert.throws(
    () => parseActionsLockOptions('install', ['.github/workflows/ci.yml']),
    /Mode does not accept workflow paths/,
  )
})

test('verifyActionsLockBinary checks file existence, SRI format, and sha512 digest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-al-verify-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const binPath = path.join(dir, 'bin')
  assert.equal(verifyActionsLockBinary(binPath, sriSha512('hello')), false)

  writeFileSync(binPath, 'hello')
  assert.equal(verifyActionsLockBinary(binPath, 'sha256-abc'), false)
  assert.equal(verifyActionsLockBinary(binPath, sriSha512('other')), false)
  assert.equal(verifyActionsLockBinary(binPath, sriSha512('hello')), true)
})

test('installActionsLockBinary and resolveActionsLockBinary handle origin, platform, and integrity checks', async () => {
  resetMocks()
  rmSync(tempCacheDir, { force: true, recursive: true })
  mkdirSync(tempCacheDir, { recursive: true })

  // Non-gh-asset origin check
  mockState.isGhAsset = false
  await assert.rejects(
    installActionsLockBinary(),
    /Tool pin is not a GitHub release asset/,
  )
  assert.throws(
    () => resolveActionsLockBinary(),
    /Tool pin is not a GitHub release asset/,
  )

  // Missing platform entry during resolve
  mockState.isGhAsset = true
  mockState.resolvePlatformHandler = () => ({
    entry: undefined,
    platformKey: 'freebsd-x64',
  })
  assert.throws(
    () => resolveActionsLockBinary(),
    /Pinned tool has no asset for freebsd-x64/,
  )

  // Install returns false -> integrity verification error
  const expectedInstallDir = actionsLockInstallDir(tempCacheDir, '0.4.1')
  const expectedBinPath = actionsLockBinaryPath(
    expectedInstallDir,
    process.platform,
  )
  const payload = 'binary-content-v0.4.1'
  const expectedSri = sriSha512(payload)

  mockState.installHandler = async () => false
  mockState.resolvePlatformHandler = () => ({
    entry: { asset: 'test', integrity: expectedSri },
    platformKey: 'darwin-arm64',
  })
  await assert.rejects(
    installActionsLockBinary(),
    /Pinned tool install failed integrity verification/,
  )

  // Resolve before binary exists on disk
  assert.throws(
    () => resolveActionsLockBinary(),
    /Pinned tool is missing or failed integrity verification/,
  )

  // Successful install writes verified binary and resolve succeeds
  mockState.installHandler = async config => {
    const dir = String(config.installDir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(expectedBinPath, payload)
    return true
  }
  const installedPath = await installActionsLockBinary()
  assert.equal(installedPath, expectedBinPath)
  assert.equal(resolveActionsLockBinary(), expectedBinPath)
})

test('runActionsLock validates and executes against the requested repository', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-lock-root-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  spawnSync('git', ['init', '-q'], { cwd: root })
  spawnSync(
    'git',
    ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'],
    { cwd: root },
  )

  let execution:
    | { binary: string; args: readonly string[]; cwd?: string }
    | undefined
  const result = await runActionsLock({
    repositoryRoot: root,
    options: {
      json: true,
      mode: 'generate',
      workflowPaths: ['.github/workflows/vowen-code-coverage.yml'],
    },
    dependencies: {
      execute: async (binary, args, options) => {
        execution = { binary, args, cwd: options?.cwd }
        return { code: 0 }
      },
      install: async () => '/unused',
      resolveBinary: () => '/tools/gh-actions-lock',
    },
  })

  assert.equal(result.exitCode, 0)
  assert.deepEqual(execution, {
    binary: '/tools/gh-actions-lock',
    args: [
      '--no-narrow',
      '--no-interactive',
      '--json',
      '--',
      '.github/workflows/vowen-code-coverage.yml',
    ],
    cwd: root,
  })
})

test('runActionsLock covers install, doctor, default dependencies, and generateActionsLockForRepository', async () => {
  resetMocks()
  const installDir = actionsLockInstallDir(tempCacheDir, '0.4.1')
  const binPath = actionsLockBinaryPath(installDir, process.platform)
  const payload = 'verified-binary'
  const sri = sriSha512(payload)
  mockState.resolvePlatformHandler = () => ({
    entry: { asset: 'test', integrity: sri },
    platformKey: 'darwin-arm64',
  })
  mockState.installHandler = async () => {
    mkdirSync(installDir, { recursive: true })
    writeFileSync(binPath, payload)
    return true
  }

  await withEnv(
    { GH_ACTIONS_LOCK_WORKFLOWS_DIR: undefined, GH_HOST: undefined },
    async () => {
      // Install mode with default dependencies
      const installResult = await runActionsLock({
        options: { json: false, mode: 'install', workflowPaths: [] },
      })
      assert.deepEqual(installResult, {
        data: { binaryPath: binPath, installed: true, version: '0.4.1' },
        exitCode: 0,
      })

      // Doctor mode with default execute (capture: true), non-empty stdout
      mockState.spawnHandler = async () => ({
        code: 0,
        stderr: '',
        stdout: 'gh-actions-lock 0.4.1\n',
      })
      const doctorOk = await runActionsLock({
        options: { json: false, mode: 'doctor', workflowPaths: [] },
      })
      assert.deepEqual(doctorOk, {
        data: { binaryPath: binPath, version: 'gh-actions-lock 0.4.1' },
        exitCode: 0,
      })
      assert.equal(mockState.spawnCalls[0]?.args[0], '--version')
      assert.equal(mockState.spawnCalls[0]?.options.stdioString, true)

      // Doctor mode with empty stdout falls back to TOOL_VERSION
      mockState.spawnHandler = async () => ({
        code: 0,
        stderr: '',
        stdout: '   ',
      })
      const doctorFallback = await runActionsLock({
        options: { json: false, mode: 'doctor', workflowPaths: [] },
      })
      assert.deepEqual(doctorFallback, {
        data: { binaryPath: binPath, version: '0.4.1' },
        exitCode: 0,
      })

      // Doctor mode with non-zero and null exit codes
      mockState.spawnHandler = async () => ({
        code: 3,
        stderr: 'bad',
        stdout: '',
      })
      assert.deepEqual(
        await runActionsLock({
          options: { json: false, mode: 'doctor', workflowPaths: [] },
        }),
        { data: undefined, exitCode: 3 },
      )
      mockState.spawnHandler = async () => ({
        code: null,
        stderr: '',
        stdout: '',
      })
      assert.deepEqual(
        await runActionsLock({
          options: { json: false, mode: 'doctor', workflowPaths: [] },
        }),
        { data: undefined, exitCode: 2 },
      )

      // generateActionsLockForRepository installs then executes generate with capture: false
      mockState.spawnCalls.length = 0
      mockState.spawnHandler = async () => ({ code: null })
      const genResult = await generateActionsLockForRepository(tempRepoRoot, [
        '.github/workflows/ci.yml',
      ])
      assert.deepEqual(genResult, { data: undefined, exitCode: 2 })
      assert.equal(mockState.spawnCalls[0]?.options.stdio, 'inherit')
    },
  )
})

test('runActionsLockCommand handles json, logger output, default argv, and error formatting', async t => {
  resetMocks()
  const installDir = actionsLockInstallDir(tempCacheDir, '0.4.1')
  const binPath = actionsLockBinaryPath(installDir, process.platform)
  const payload = 'verified-binary-cmd'
  const sri = sriSha512(payload)
  mkdirSync(installDir, { recursive: true })
  writeFileSync(binPath, payload)
  mockState.resolvePlatformHandler = () => ({
    entry: { asset: 'test', integrity: sri },
    platformKey: 'darwin-arm64',
  })
  mockState.installHandler = async () => true
  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: 'v0.4.1',
  })

  const stdoutChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  await withEnv(
    { GH_ACTIONS_LOCK_WORKFLOWS_DIR: undefined, GH_HOST: undefined },
    async () => {
      // install without --json -> logger.success
      await runActionsLockCommand('install', [])
      assert.match(
        mockState.successLogs.at(-1) ?? '',
        /Installed verified gh-actions-lock 0\.4\.1\./,
      )

      // install with --json -> stdout JSON
      await runActionsLockCommand('install', ['--json'])
      assert.deepEqual(JSON.parse(stdoutChunks.at(-1) ?? ''), {
        binaryPath: binPath,
        installed: true,
        version: '0.4.1',
      })

      // doctor without --json -> logger.success
      await runActionsLockCommand('doctor', [])
      assert.match(mockState.successLogs.at(-1) ?? '', /Verified v0\.4\.1 at/)

      // doctor with failing code and --json -> fallback data { ok: false }
      mockState.spawnHandler = async () => ({ code: 1, stderr: '', stdout: '' })
      await runActionsLockCommand('doctor', ['--json'])
      assert.deepEqual(JSON.parse(stdoutChunks.at(-1) ?? ''), { ok: false })

      // doctor with default args parameter (process.argv.slice(2))
      mockState.spawnHandler = async () => ({
        code: 0,
        stderr: '',
        stdout: 'v0.4.1',
      })
      const savedArgv = process.argv
      process.argv = [process.execPath, 'doctor.mts', '--json']
      try {
        const res = await runActionsLockCommand('doctor')
        assert.equal(res.exitCode, 0)
      } finally {
        process.argv = savedArgv
      }

      // generate does not print via printResult
      const countBeforeGenerate = stdoutChunks.length
      await runActionsLockCommand('generate', ['--json'])
      assert.equal(stdoutChunks.length, countBeforeGenerate)

      // Error with --json writes structured error and returns exitCode 2
      const errResult = await runActionsLockCommand('doctor', [
        '--json',
        '.github/workflows/bad.yml',
      ])
      assert.deepEqual(errResult, { data: undefined, exitCode: 2 })
      const errPayload = JSON.parse(stdoutChunks.at(-1) ?? '') as {
        error: string
        exitCode: number
      }
      assert.equal(errPayload.exitCode, 2)
      assert.match(errPayload.error, /Mode does not accept workflow paths/)

      // Error without --json rethrows
      await assert.rejects(
        runActionsLockCommand('doctor', ['.github/workflows/bad.yml']),
        /Mode does not accept workflow paths/,
      )
    },
  )
})
