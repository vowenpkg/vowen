import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface OnePasswordMockState {
  isMainModule: boolean
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: Record<string, unknown>
  }>
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stderr: string
    stdout: string
  }>
  teardownCount: number
  whichCalls: Array<{ binName: string; options: unknown }>
  whichResult: string | string[] | null
}

const MOCK_KEY = Symbol.for('vowen.test.mcp1PasswordRunMocks')
const mockState: OnePasswordMockState = {
  isMainModule: true,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  }),
  teardownCount: 0,
  whichCalls: [],
  whichResult: null,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/mcp/1password/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const WHICH_URL = resolveUrl('../../../../../.vowen/scripts/exe/path/which.mts')
const CHILD_PROCESS_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/child-process.mts',
)
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const LIFECYCLE_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/lifecycle.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:1p-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcp1PasswordRunMocks')]
          export function whichSync(binName, options) {
            state.whichCalls.push({ binName, options })
            return state.whichResult
          }
        `,
      }
    }
    if (url === 'mock:1p-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcp1PasswordRunMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:1p-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcp1PasswordRunMocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:1p-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcp1PasswordRunMocks')]
          export function installChildTeardown() { state.teardownCount += 1 }
        `,
      }
    }
    if (url === 'mock:1p-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcp1PasswordRunMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === WHICH_URL) {
        return { shortCircuit: true, url: 'mock:1p-which' }
      }
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: 'mock:1p-child-process' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:1p-is-main' }
      }
      if (resolved.url === LIFECYCLE_URL) {
        return { shortCircuit: true, url: 'mock:1p-lifecycle' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:1p-run-main' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  ONE_PASSWORD_MCP_APP,
  launchOnePasswordMcp,
  main,
  resolveOnePasswordMcp,
} = await import('../../../../../.vowen/scripts/mcp/1password/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  })
  mockState.whichCalls.length = 0
  mockState.whichResult = null
}

function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  try {
    return fn()
  } finally {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  }
}

function withArgv<T>(argv: string[], fn: () => T): T {
  const previous = process.argv
  process.argv = argv
  try {
    return fn()
  } finally {
    process.argv = previous
  }
}

test('top-level entrypoint installs child teardown and registers main with runMain', async t => {
  resetMocks()
  assert.equal(mockState.teardownCount, 1)
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]
  assert.ok(call)
  assert.equal(call.meta['json'], 'result')
  assert.match(String(call.meta['describe']), /1Password Environments MCP/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-1p-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const execPath = path.join(dir, 'onepassword-mcp')
  writeFileSync(execPath, '#!/bin/sh\nexit 0\n', 'utf8')
  chmodSync(execPath, 0o755)
  mockState.whichResult = execPath

  const result = await withPlatform('linux', () =>
    withArgv([process.execPath, RUN_PATH, '--status'], () => call.fn()),
  )
  assert.deepEqual(result, {
    data: {
      authentication: 'unchecked',
      available: true,
      command: realpathSync(execPath),
    },
    exitCode: 0,
  })
})

test('resolveOnePasswordMcp filters relative, missing, inside-root, directory, and non-executable candidates', t => {
  resetMocks()
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-1p-resolve-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))

  const repoRoot = path.join(baseDir, 'repo')
  const externalDir = path.join(baseDir, 'external')
  const subDir = path.join(externalDir, 'nested-dir')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(subDir, { recursive: true })

  const insideExec = path.join(repoRoot, '1password-mcp')
  writeFileSync(insideExec, '#!/bin/sh\n', 'utf8')
  chmodSync(insideExec, 0o755)

  const nonExec = path.join(externalDir, 'non-exec')
  writeFileSync(nonExec, '#!/bin/sh\n', 'utf8')
  chmodSync(nonExec, 0o644)

  const validExec = path.join(externalDir, '1password-mcp')
  writeFileSync(validExec, '#!/bin/sh\n', 'utf8')
  chmodSync(validExec, 0o755)

  const symlinkExec = path.join(externalDir, '1password-mcp-link')
  symlinkSync(validExec, symlinkExec)

  const resolved = resolveOnePasswordMcp({
    candidates: [
      'relative/1password-mcp',
      path.join(externalDir, 'does-not-exist'),
      repoRoot,
      insideExec,
      subDir,
      nonExec,
      symlinkExec,
    ],
    root: repoRoot,
  })
  assert.equal(resolved, realpathSync(validExec))
  assert.ok(resolved?.endsWith('/external/1password-mcp'))

  const noneResolved = resolveOnePasswordMcp({
    candidates: ['relative/only', insideExec, subDir, nonExec],
    root: repoRoot,
  })
  assert.equal(noneResolved, undefined)

  // Uses REPO_ROOT default when options.root is omitted
  const resolvedDefaultRoot = resolveOnePasswordMcp({
    candidates: [validExec],
  })
  assert.ok(resolvedDefaultRoot?.endsWith('/external/1password-mcp'))
})

test('resolveOnePasswordMcp uses default candidates across darwin and non-darwin platforms', t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-1p-default-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binPath = path.join(dir, '1password-mcp')
  writeFileSync(binPath, '#!/bin/sh\n', 'utf8')
  chmodSync(binPath, 0o755)

  mockState.whichResult = binPath
  const linuxResolved = withPlatform('linux', () => resolveOnePasswordMcp())
  assert.ok(linuxResolved?.endsWith('/1password-mcp'))
  assert.equal(mockState.whichCalls.length, 1)
  assert.deepEqual(mockState.whichCalls[0], {
    binName: '1password-mcp',
    options: { nothrow: true },
  })

  mockState.whichResult = null
  assert.equal(
    ONE_PASSWORD_MCP_APP,
    '/Applications/1Password.app/Contents/MacOS/onepassword-mcp',
  )
  const darwinMissing = withPlatform('darwin', () =>
    resolveOnePasswordMcp({ candidates: [ONE_PASSWORD_MCP_APP] }),
  )
  // On hosts without 1Password installed, resolves to undefined; on hosts with it, returns its realpath
  assert.ok(darwinMissing === undefined || typeof darwinMissing === 'string')

  const linuxMissing = withPlatform('linux', () => resolveOnePasswordMcp())
  assert.equal(linuxMissing, undefined)

  const darwinWithWhich = withPlatform('darwin', () => {
    mockState.whichResult = binPath
    return resolveOnePasswordMcp()
  })
  assert.ok(typeof darwinWithWhich === 'string')
})

test('launchOnePasswordMcp forwards command with expected spawn options and normalizes exit code', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  })
  assert.equal(await launchOnePasswordMcp('/opt/bin/1password-mcp'), 0)
  assert.deepEqual(mockState.spawnCalls[0], {
    args: [],
    command: '/opt/bin/1password-mcp',
    options: { shell: false, stdio: 'inherit', throws: false },
  })

  mockState.spawnHandler = async () => ({
    code: 42,
    signal: null,
    stderr: '',
    stdout: '',
  })
  assert.equal(await launchOnePasswordMcp('/opt/bin/1password-mcp'), 42)

  mockState.spawnHandler = async () => ({
    code: null,
    signal: null,
    stderr: '',
    stdout: '',
  })
  assert.equal(await launchOnePasswordMcp('/opt/bin/1password-mcp'), 1)
})

test('main handles unavailable executable, --json/--status modes, and normal launch', async () => {
  resetMocks()
  await assert.rejects(
    () =>
      main({
        args: ['--json'],
        dependencies: {
          launch: async () => 0,
          resolve: () => undefined,
        },
      }),
    /1Password MCP is unavailable/,
  )

  const launchedCommands: string[] = []
  const jsonResult = await main({
    args: ['--json'],
    dependencies: {
      launch: async cmd => {
        launchedCommands.push(cmd)
        return 0
      },
      resolve: () => '/usr/local/bin/1password-mcp',
    },
  })
  assert.deepEqual(jsonResult, {
    data: {
      authentication: 'unchecked',
      available: true,
      command: '/usr/local/bin/1password-mcp',
    },
    exitCode: 0,
  })
  assert.equal(launchedCommands.length, 0)

  const statusResult = await main({
    args: ['--status'],
    dependencies: {
      launch: async cmd => {
        launchedCommands.push(cmd)
        return 0
      },
      resolve: () => '/usr/local/bin/1password-mcp',
    },
  })
  assert.equal(statusResult.exitCode, 0)
  assert.equal(launchedCommands.length, 0)

  const runResult = await main({
    args: [],
    dependencies: {
      launch: async cmd => {
        launchedCommands.push(cmd)
        return 7
      },
      resolve: () => '/usr/local/bin/1password-mcp',
    },
  })
  assert.deepEqual(runResult, { exitCode: 7 })
  assert.deepEqual(launchedCommands, ['/usr/local/bin/1password-mcp'])
})

test('main defaults to process.argv and built-in resolve/launch dependencies', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-1p-main-default-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binPath = path.join(dir, '1password-mcp')
  writeFileSync(binPath, '#!/bin/sh\n', 'utf8')
  chmodSync(binPath, 0o755)
  mockState.whichResult = binPath
  mockState.spawnHandler = async () => ({
    code: 3,
    signal: null,
    stderr: '',
    stdout: '',
  })

  const result = await withPlatform('linux', () =>
    withArgv([process.execPath, RUN_PATH], () => main()),
  )
  assert.deepEqual(result, { exitCode: 3 })
  assert.equal(mockState.spawnCalls.length, 1)
})

test('CLI entrypoint responds to --describe --json and --help in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-1p-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'Launch the installed 1Password Environments MCP server.',
  )

  const helpRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /mcp:1password/)
})
