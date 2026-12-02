import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnSyncResultLike {
  status: number | null
  stderr?: string
  stdout?: string
}

interface LintSwiftMockState {
  findSwiftTargetDirs: (repoRoot: string) => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: {
    fail: string[]
    info: string[]
    warn: string[]
  }
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  scriptStdio: (stdio: unknown) => unknown
  setRepoRoot: (value: string) => void
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
  whichSync: (
    binName: string,
    options?: { nothrow?: boolean },
  ) => string | string[] | null
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/swift.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.lint.swift.mocks')

const state: LintSwiftMockState = {
  findSwiftTargetDirs: () => [],
  isMainModule: () => true,
  logs: {
    fail: [],
    info: [],
    warn: [],
  },
  repoRoot: '/tmp/mock-lint-swift-repo',
  runMainCalls: [],
  scriptStdio: stdio => stdio,
  setRepoRoot: () => {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  whichSync: () => '/usr/bin/swiftlint',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function getScriptLogger() {
  return {
    fail(message) { state.logs.fail.push(String(message)) },
    info(message) { state.logs.info.push(String(message)) },
    warn(message) { state.logs.warn.push(String(message)) },
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio(stdio)
}
`)

const WHICH_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function whichSync(binName, options) {
  return state.whichSync(binName, options)
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const SWIFT_TARGETS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function findSwiftTargetDirs(repoRoot) {
  return state.findSwiftTargetDirs(repoRoot)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.swift.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => {
  state.repoRoot = value
  REPO_ROOT = value
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../exe/path/which.mts') {
        return { shortCircuit: true, url: WHICH_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../eco/swift-targets.mts') {
        return { shortCircuit: true, url: SWIFT_TARGETS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const swiftModule = await import('../../../../.vowen/scripts/lint/swift.mts')

function resetState(): void {
  state.findSwiftTargetDirs = () => []
  state.isMainModule = () => true
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.logs.warn.length = 0
  state.scriptStdio = stdio => stdio
  state.setRepoRoot('/tmp/mock-lint-swift-repo')
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.whichSync = () => '/usr/bin/swiftlint'
}

test('entrypoint guard registers main runner with SCRIPT_META', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /swiftlint/)
  assert.match(
    entry.meta.help,
    /Usage: node \.vowen\/scripts\/lint\/swift\.mts/,
  )

  state.findSwiftTargetDirs = () => []
  entry.fn()
  assert.deepEqual(state.logs.info, [
    'lint-swift: no Swift target found; nothing to lint.',
  ])
})

test('buildSwiftLintArgs switches between strict lint and --fix', () => {
  assert.deepEqual(swiftModule.buildSwiftLintArgs(), ['lint', '--strict'])
  assert.deepEqual(swiftModule.buildSwiftLintArgs({ fix: false }), [
    'lint',
    '--strict',
  ])
  assert.deepEqual(swiftModule.buildSwiftLintArgs({ fix: true }), [
    'lint',
    '--strict',
    '--fix',
  ])
})

test('main handles empty targets, missing swiftlint, clean runs, and failures', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const root = '/tmp/mock-lint-swift-repo'
  const pkg = `${root}/Packages/Kit`

  // 1. No targets
  resetState()
  state.setRepoRoot(root)
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.deepEqual(state.logs.info, [
    'lint-swift: no Swift target found; nothing to lint.',
  ])

  // 2. Missing swiftlint (null and non-string return)
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root]
  state.whichSync = () => null
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /swiftlint not on PATH/)

  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root]
  state.whichSync = () => ['/usr/bin/swiftlint']
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /swiftlint not on PATH/)

  // 3. Clean run across root and nested package
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root, pkg]
  process.exitCode = 0
  swiftModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 2)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: ['lint', '--strict'],
    command: '/usr/bin/swiftlint',
    options: { cwd: root, stdio: 'inherit' },
  })
  assert.deepEqual(state.spawnSyncCalls[1], {
    args: ['lint', '--strict'],
    command: '/usr/bin/swiftlint',
    options: { cwd: pkg, stdio: 'inherit' },
  })
  assert.deepEqual(state.logs.info, [
    'lint-swift: swiftlint lint --strict (.)',
    'lint-swift: swiftlint lint --strict (Packages/Kit)',
    'lint-swift: clean.',
  ])

  // 4. Non-zero status sets failed and exitCode = 1
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root, pkg]
  state.spawnSyncHandler = call => ({
    status: call.options.cwd === pkg ? 1 : 0,
  })
  process.exitCode = 0
  swiftModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(state.logs.fail[0] ?? '', /lint-swift: swiftlint findings\./)
})

test('CLI entrypoint responds to --describe --json, --help, and --fix via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-swift-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'swift.mts',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/lint\/swift\.mts/)

  const preload = path.join(dir, 'preload.mjs')
  const mockChild = path.join(dir, 'mock-child.mjs')
  const mockWhich = path.join(dir, 'mock-which.mjs')
  const mockEco = path.join(dir, 'mock-eco.mjs')
  const mockPaths = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync() {
  return { status: Number(process.env.MOCK_STATUS ?? '0'), stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    mockWhich,
    `export function whichSync() {
  return '/usr/bin/swiftlint'
}
`,
  )
  writeFileSync(
    mockEco,
    `export function findSwiftTargetDirs() {
  return [${JSON.stringify(dir)}]
}
`,
  )
  writeFileSync(
    mockPaths,
    `export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(SCRIPT_URL)}) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockChild).href)} }
      }
      if (specifier === '../exe/path/which.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockWhich).href)} }
      }
      if (specifier === '../eco/swift-targets.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockEco).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockPaths).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const fixPass = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fix'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '0' },
      timeout: 15_000,
    },
  )
  assert.equal(fixPass.status, 0, fixPass.stderr)
  assert.match(fixPass.stdout, /lint-swift: swiftlint lint --strict --fix/)
  assert.match(fixPass.stdout, /lint-swift: clean\./)

  const fixFail = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fix'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '1' },
      timeout: 15_000,
    },
  )
  assert.equal(fixFail.status, 1)
  assert.match(fixFail.stderr, /lint-swift: swiftlint --fix failed\./)
})
