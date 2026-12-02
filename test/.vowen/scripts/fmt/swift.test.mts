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

interface SwiftMockState {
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
  new URL('../../../../.vowen/scripts/fmt/swift.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fmt.swift.mocks')

const state: SwiftMockState = {
  findSwiftTargetDirs: () => [],
  isMainModule: () => true,
  logs: {
    fail: [],
    info: [],
    warn: [],
  },
  repoRoot: '/tmp/mock-swift-repo',
  runMainCalls: [],
  scriptStdio: stdio => stdio,
  setRepoRoot: () => {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  whichSync: () => '/usr/bin/swift-format',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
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
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
export function whichSync(binName, options) {
  return state.whichSync(binName, options)
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const SWIFT_TARGETS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
export function findSwiftTargetDirs(repoRoot) {
  return state.findSwiftTargetDirs(repoRoot)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.swift.mocks')]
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

const swiftModule = await import('../../../../.vowen/scripts/fmt/swift.mts')

function resetState(): void {
  state.findSwiftTargetDirs = () => []
  state.isMainModule = () => true
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.logs.warn.length = 0
  state.scriptStdio = stdio => stdio
  state.setRepoRoot('/tmp/mock-swift-repo')
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.whichSync = () => '/usr/bin/swift-format'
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
  assert.match(entry.meta.describe, /swift-format/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/fmt\/swift\.mts/)

  state.findSwiftTargetDirs = () => []
  entry.fn()
  assert.deepEqual(state.logs.info, [
    'fmt-swift: no Swift target found; nothing to format.',
  ])
})

test('buildSwiftFormatArgs switches between format and lint --strict', () => {
  assert.deepEqual(swiftModule.buildSwiftFormatArgs('/repo/App'), [
    'format',
    '--in-place',
    '--recursive',
    '/repo/App',
  ])
  assert.deepEqual(
    swiftModule.buildSwiftFormatArgs('/repo/App', { check: false }),
    ['format', '--in-place', '--recursive', '/repo/App'],
  )
  assert.deepEqual(
    swiftModule.buildSwiftFormatArgs('/repo/App', { check: true }),
    ['lint', '--strict', '--recursive', '/repo/App'],
  )
})

test('main handles empty targets, missing swift-format, clean runs, and failures', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const root = '/tmp/mock-swift-repo'
  const pkg = `${root}/Packages/Kit`

  // 1. No targets
  resetState()
  state.setRepoRoot(root)
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.deepEqual(state.logs.info, [
    'fmt-swift: no Swift target found; nothing to format.',
  ])

  // 2. Missing swift-format (null and non-string return)
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root]
  state.whichSync = () => null
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /swift-format not on PATH/)

  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root]
  state.whichSync = () => ['/usr/bin/swift-format']
  swiftModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /swift-format not on PATH/)

  // 3. Clean rewrite run across root and nested package
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root, pkg]
  process.exitCode = 0
  swiftModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 2)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: ['format', '--in-place', '--recursive', root],
    command: '/usr/bin/swift-format',
    options: { cwd: root, stdio: 'inherit' },
  })
  assert.deepEqual(state.spawnSyncCalls[1]?.args, [
    'format',
    '--in-place',
    '--recursive',
    pkg,
  ])
  assert.deepEqual(state.logs.info, [
    `fmt-swift: swift-format format --in-place --recursive ${root} (.)`,
    `fmt-swift: swift-format format --in-place --recursive ${pkg} (Packages/Kit)`,
    'fmt-swift: clean.',
  ])

  // 4. Non-zero status sets failed and exitCode = 1
  resetState()
  state.setRepoRoot(root)
  state.findSwiftTargetDirs = () => [root, pkg]
  state.spawnSyncHandler = call => ({
    status: call.args.includes(pkg) ? 1 : 0,
  })
  process.exitCode = 0
  swiftModule.main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(state.logs.fail, ['fmt-swift: swift-format failed.'])
})

test('CLI entrypoint responds to --describe --json, --help, and --check via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-swift-cli-'))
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
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/fmt\/swift\.mts/)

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
  return '/usr/bin/swift-format'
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

  const checkPass = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--check'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '0' },
      timeout: 15_000,
    },
  )
  assert.equal(checkPass.status, 0, checkPass.stderr)
  assert.match(checkPass.stdout, /fmt-swift: clean\./)

  const checkFail = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--check'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '1' },
      timeout: 15_000,
    },
  )
  assert.equal(checkFail.status, 1)
  assert.match(checkFail.stderr, /fmt-swift: formatting drift found\./)
})
