import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown> | undefined
}

interface MockState {
  existsSyncImpl?: ((target: string) => boolean) | undefined
  isMainModuleImpl?: ((url: string) => boolean) | undefined
  spawnCalls: SpawnCall[]
  spawnSyncImpl?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => { status: number | null; stderr: string; stdout: string })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.install.git-hooks.test.mocks')
const mockState: MockState = { spawnCalls: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'install/git-hooks.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_QUERY = '?git-hooks-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_FS_URL = `mock:git-hooks-fs${MOCK_QUERY}`
const MOCK_CHILD_URL = `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_FS_URL,
    `
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.install.git-hooks.test.mocks')]
export function existsSync(target) {
  if (state.existsSyncImpl) {
    return state.existsSyncImpl(String(target))
  }
  return realFs.existsSync(target)
}
`,
  ],
  [
    MOCK_CHILD_URL,
    `
import * as real from '${scriptUrl('process/child-process.mts')}'
const state = globalThis[Symbol.for('vowen.install.git-hooks.test.mocks')]
export function spawnSync(cmd, args = [], options = {}) {
  state.spawnCalls.push({ cmd, args: [...args], options })
  if (state.spawnSyncImpl) {
    return state.spawnSyncImpl(cmd, [...args], options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
export const spawn = real.spawn
export const isSpawnError = real.isSpawnError
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: MOCK_FS_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const gitHooks = (await import(SCRIPT_URL)) as {
  main: () => void
  resolveRepoRoot: () => string
}

function resetMocks(t: test.TestContext): void {
  mockState.existsSyncImpl = undefined
  mockState.isMainModuleImpl = undefined
  mockState.spawnCalls = []
  mockState.spawnSyncImpl = undefined
  const prevExitCode = process.exitCode
  t.after(() => {
    mockState.existsSyncImpl = undefined
    mockState.isMainModuleImpl = undefined
    mockState.spawnCalls = []
    mockState.spawnSyncImpl = undefined
    process.exitCode = prevExitCode
  })
}

test('resolveRepoRoot finds package.json ancestor and falls back to script dir when absent', t => {
  resetMocks(t)

  const resolved = gitHooks.resolveRepoRoot()
  assert.equal(resolved, process.cwd())
  assert.equal(existsSync(path.join(resolved, 'package.json')), true)

  mockState.existsSyncImpl = () => false
  assert.equal(gitHooks.resolveRepoRoot(), path.dirname(SCRIPT_PATH))
})

test('main returns early when .git or .git-hooks is missing', t => {
  resetMocks(t)
  const repoRoot = gitHooks.resolveRepoRoot()

  mockState.existsSyncImpl = target => target !== path.join(repoRoot, '.git')
  gitHooks.main()
  assert.equal(mockState.spawnCalls.length, 0)

  mockState.existsSyncImpl = target => target === path.join(repoRoot, '.git')
  gitHooks.main()
  assert.equal(mockState.spawnCalls.length, 0)
})

test('main skips setting core.hooksPath when already configured to .git-hooks', t => {
  resetMocks(t)
  const repoRoot = gitHooks.resolveRepoRoot()

  mockState.existsSyncImpl = target =>
    target === path.join(repoRoot, '.git') ||
    target === path.join(repoRoot, '.git-hooks')
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '  .git-hooks\n',
  })

  gitHooks.main()
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.cmd, 'git')
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'config',
    '--local',
    '--get',
    'core.hooksPath',
  ])
  assert.equal(mockState.spawnCalls[0]?.options?.cwd, repoRoot)
  assert.deepEqual(mockState.spawnCalls[0]?.options?.stdio, [
    'ignore',
    'pipe',
    'pipe',
  ])
})

test('main configures core.hooksPath when unset or pointing elsewhere', t => {
  resetMocks(t)
  const repoRoot = gitHooks.resolveRepoRoot()

  mockState.existsSyncImpl = target =>
    target === path.join(repoRoot, '.git') ||
    target === path.join(repoRoot, '.git-hooks')

  for (const getResult of [
    { status: 1, stderr: '', stdout: '' },
    { status: 0, stderr: '', stdout: '.husky\n' },
  ]) {
    mockState.spawnCalls = []
    process.exitCode = undefined
    mockState.spawnSyncImpl = (_cmd, args) => {
      if (args.includes('--get')) {
        return getResult
      }
      return { status: 0, stderr: '', stdout: '' }
    }

    gitHooks.main()
    assert.equal(mockState.spawnCalls.length, 2)
    assert.deepEqual(mockState.spawnCalls[1]?.args, [
      'config',
      '--local',
      'core.hooksPath',
      '.git-hooks',
    ])
    assert.equal(mockState.spawnCalls[1]?.options?.cwd, repoRoot)
    assert.equal(process.exitCode, undefined)
  }
})

test('main writes stderr and sets exitCode 1 when setting core.hooksPath fails', t => {
  resetMocks(t)
  const repoRoot = gitHooks.resolveRepoRoot()

  mockState.existsSyncImpl = target =>
    target === path.join(repoRoot, '.git') ||
    target === path.join(repoRoot, '.git-hooks')
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args.includes('--get')) {
      return { status: 1, stderr: '', stdout: '' }
    }
    return {
      status: 128,
      stderr: '  fatal: could not lock config file  \n',
      stdout: '',
    }
  }

  let stderrOutput = ''
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrOutput += String(chunk)
      return true
    },
  )

  process.exitCode = undefined
  gitHooks.main()
  assert.equal(
    stderrOutput,
    '[install-git-hooks] failed to set core.hooksPath: fatal: could not lock config file\n',
  )
  assert.equal(process.exitCode, 1)
})

test('CLI entrypoint responds to --describe, --help, and isolated --import runs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-hooks-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'git-hooks.mts')
  assert.match(manifest.description, /core\.hooksPath/)

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/install\/git-hooks\.mts/,
  )

  const preloadPath = path.join(dir, 'preload.mjs')
  const childMockPath = path.join(dir, 'child-mock.mjs')
  const fsMockPath = path.join(dir, 'fs-mock.mjs')
  writeFileSync(
    fsMockPath,
    `import * as realFs from 'node:fs'
export function existsSync(target) {
  if (String(target).endsWith('/.git') || String(target).endsWith('/.git-hooks')) {
    return true
  }
  return realFs.existsSync(target)
}
`,
  )
  writeFileSync(
    childMockPath,
    `export function spawnSync(_cmd, args) {
  if (args.includes('--get')) {
    return { status: 1, stdout: '', stderr: '' }
  }
  if (process.env.TEST_GIT_SET_FAIL === '1') {
    return { status: 1, stdout: '', stderr: 'mock git config error\\n' }
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMockPath).href)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const okRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(okRun.status, 0, okRun.stderr)

  const failRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, TEST_GIT_SET_FAIL: '1' },
    },
  )
  assert.equal(failRun.status, 1)
  assert.match(
    failRun.stderr,
    /\[install-git-hooks\] failed to set core\.hooksPath: mock git config error/,
  )
})

test.after(() => {
  hooks.deregister()
})
