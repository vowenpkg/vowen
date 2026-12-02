import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResultLike {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  stdout: string | undefined
}

interface FuzzMockState {
  getScriptArgs: () => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  isWin32: () => boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  safeProcessEnv: () => NodeJS.ProcessEnv | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => SpawnResultLike
}

const FUZZ_SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/fuzz.mts', import.meta.url),
)
const FUZZ_SCRIPT_URL = pathToFileURL(FUZZ_SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fuzz.mocks')

const state: FuzzMockState = {
  getScriptArgs: () => [],
  isMainModule: () => true,
  isWin32: () => false,
  logs: [],
  repoRoot: process.cwd(),
  runMainCalls: [],
  safeProcessEnv: () => ({}),
  spawnCalls: [],
  spawnHandler: () => ({ code: 0, signal: null, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PLATFORM_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export function isWin32() {
  return state.isWin32()
}
`)

const ENV_REWIRE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export function safeProcessEnv() {
  return state.safeProcessEnv()
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export async function spawn(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnCalls.push(call)
  return state.spawnHandler(call)
}
`)

const TLS_ENV_MOCK_URL = inlineModule(`
export async function withFilteredTlsChildEnv(fn) {
  return await fn({ PATH: process.env.PATH ?? '' })
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
export function getScriptLogger() {
  return {
    info(message) { state.logs.push(message) },
    log(message) { state.logs.push(message) },
    warn(message) { state.logs.push(message) },
    error(message) { state.logs.push(message) },
    fail(message) { state.logs.push(message) },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fuzz.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const TEST_REPO_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-fuzz-repo-'))
state.repoRoot = TEST_REPO_ROOT

const PATHS_STATIC_MOCK_URL = inlineModule(`
export const REPO_ROOT = ${JSON.stringify(TEST_REPO_ROOT)}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === FUZZ_SCRIPT_URL) {
      if (specifier === './constants/platform.mts') {
        return { shortCircuit: true, url: PLATFORM_MOCK_URL }
      }
      if (specifier === './env/rewire.mts') {
        return { shortCircuit: true, url: ENV_REWIRE_MOCK_URL }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === './process/tls-child-env.mts') {
        return { shortCircuit: true, url: TLS_ENV_MOCK_URL }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: PATHS_STATIC_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(TEST_REPO_ROOT, { force: true, recursive: true })
})

const fuzzModule = await import('../../../.vowen/scripts/fuzz.mts')

function resetState(): void {
  state.getScriptArgs = () => []
  state.isWin32 = () => false
  state.logs.length = 0
  state.safeProcessEnv = () => ({})
  state.spawnCalls.length = 0
  state.spawnHandler = () => ({ code: 0, signal: null, stderr: '', stdout: '' })
}

function writeTestRepoFile(relPath: string, content: string): string {
  const fullPath = path.join(TEST_REPO_ROOT, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

test('pure helpers validate languages, discover lanes, select lanes, and parse Rust fuzz targets', () => {
  assert.deepEqual(fuzzModule.FUZZ_LANGUAGES, ['js', 'rust', 'go', 'cpp'])
  assert.equal(fuzzModule.isFuzzLanguage('rust'), true)
  assert.equal(fuzzModule.isFuzzLanguage('python'), false)

  assert.deepEqual(
    fuzzModule.discoverFuzzLanes({
      'test:fuzz:cpp': 'a',
      'test:fuzz:js': 'b',
      'test:unit': 'c',
    }),
    ['js', 'cpp'],
  )

  assert.deepEqual(
    fuzzModule.selectFuzzLanes(['js', 'rust'], { all: true, language: 'js' }),
    [],
  )
  assert.deepEqual(
    fuzzModule.selectFuzzLanes(['js', 'rust'], { language: 'rust' }),
    ['rust'],
  )
  assert.deepEqual(fuzzModule.selectFuzzLanes(['js'], { language: 'go' }), [])
  assert.deepEqual(fuzzModule.selectFuzzLanes(['js', 'go'], { all: true }), [
    'js',
    'go',
  ])
  assert.deepEqual(fuzzModule.selectFuzzLanes(['go'], {}), ['go'])
  assert.deepEqual(fuzzModule.selectFuzzLanes(['js', 'go'], {}), [])

  const manifest = `
[package]
name = "fuzz-suite"

[[bin]]
path = "fuzz_targets/missing_name.rs"

[[bin]]
name = "target_one"
path = "fuzz_targets/one.rs"

[[bin]]
name = 'target_two'

[[bin]]
name = "target_one"
`
  assert.deepEqual(fuzzModule.rustFuzzTargets(manifest), [
    'target_one',
    'target_two',
  ])
})

test('entrypoint guard registers main with SCRIPT_META', async t => {
  t.after(resetState)

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta, fuzzModule.SCRIPT_META)
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /dispatches fuzz runs/)
  assert.match(entry.meta.help, /Usage: pnpm run test:fuzz/)

  writeTestRepoFile(
    'package.json',
    JSON.stringify({ scripts: { 'test:fuzz:js': 'node fuzz.mjs' } }),
  )
  state.getScriptArgs = () => []
  assert.equal(await entry.fn(), 0)
})

test('main dispatches package script lanes, validates flags, and handles exit codes', async t => {
  t.after(resetState)

  writeTestRepoFile('package.json', JSON.stringify({ name: 'empty-pkg' }))
  state.getScriptArgs = () => []
  await assert.rejects(() => fuzzModule.main(), /No fuzz lane selected/)

  state.getScriptArgs = () => ['--lane', 'invalid']
  await assert.rejects(() => fuzzModule.main(), /Unknown fuzz lane: invalid/)

  state.getScriptArgs = () => ['--run-lane', 'invalid']
  await assert.rejects(() => fuzzModule.main(), /Unknown fuzz lane: invalid/)

  state.getScriptArgs = () => ['--lane', 'go']
  await assert.rejects(
    () => fuzzModule.main(),
    /Saw test:fuzz:go was unavailable or ambiguous/,
  )

  writeTestRepoFile(
    'package.json',
    JSON.stringify({
      scripts: {
        'test:fuzz:go': 'go test',
        'test:fuzz:js': 'node js-fuzz.mjs',
      },
    }),
  )

  state.getScriptArgs = () => ['--all', 'extra-arg']
  assert.equal(await fuzzModule.main(), 0)
  assert.deepEqual(state.logs, ['fuzz: test:fuzz:js', 'fuzz: test:fuzz:go'])
  assert.equal(state.spawnCalls.length, 2)
  assert.deepEqual(state.spawnCalls[0]?.args, [
    'run',
    'test:fuzz:js',
    'extra-arg',
  ])

  resetState()
  state.getScriptArgs = () => ['--all']
  state.spawnHandler = call => ({
    code: call.args.includes('test:fuzz:js') ? 4 : 0,
    signal: null,
    stderr: '',
    stdout: '',
  })
  assert.equal(await fuzzModule.main(), 4)
  assert.equal(state.spawnCalls.length, 1)

  resetState()
  state.getScriptArgs = () => ['--lane', 'go']
  state.spawnHandler = () => ({
    code: null,
    signal: 'SIGTERM',
    stderr: '',
    stdout: '',
  })
  assert.equal(await fuzzModule.main(), 1)
})

test('main runs Rust fuzz via --run-lane rust and positional rust, including replay and errors', async t => {
  t.after(resetState)

  // Missing Cargo.toml targets
  writeTestRepoFile('fuzz/Cargo.toml', '[package]\nname = "fuzz"\n')
  state.safeProcessEnv = () => undefined
  state.getScriptArgs = () => ['--run-lane', 'rust']
  state.spawnHandler = () => ({
    code: 1,
    signal: null,
    stderr: 'no toolchain',
    stdout: '',
  })
  await assert.rejects(
    () => fuzzModule.main(),
    /Rust fuzz toolchain nightly is not ready/,
  )

  state.spawnHandler = () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: undefined,
  })
  await assert.rejects(
    () => fuzzModule.main(),
    /did not report its host target/,
  )

  state.spawnHandler = () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: 'rustc 1.85.0-nightly\nhost: aarch64-apple-darwin\n',
  })
  await assert.rejects(() => fuzzModule.main(), /No Rust fuzz targets found/)

  // Populate two targets and a replay artifact
  writeTestRepoFile(
    'fuzz/Cargo.toml',
    `[[bin]]
name = "alpha"

[[bin]]
name = "beta"
`,
  )
  writeTestRepoFile('fuzz/artifacts/crash-1', 'crash-bytes')

  // Unknown target, bad durations, extra args, invalid replay args, missing replay file
  state.getScriptArgs = () => ['rust', 'unknown-target']
  await assert.rejects(
    () => fuzzModule.main(),
    /Unknown Rust fuzz target unknown-target/,
  )

  state.getScriptArgs = () => ['rust', 'alpha', '0']
  await assert.rejects(
    () => fuzzModule.main(),
    /duration must be a positive integer/,
  )

  state.getScriptArgs = () => ['rust', 'alpha', '30', 'unexpected-input']
  await assert.rejects(
    () => fuzzModule.main(),
    /duration must be a positive integer/,
  )

  state.getScriptArgs = () => ['rust', 'alpha', '30', 'extra1', 'extra2']
  await assert.rejects(
    () => fuzzModule.main(),
    /Rust fuzz accepts one target and an optional duration/,
  )

  state.getScriptArgs = () => ['rust', 'replay', 'alpha']
  await assert.rejects(
    () => fuzzModule.main(),
    /Usage: pnpm run test:fuzz:rust replay/,
  )

  state.getScriptArgs = () => ['rust', 'replay', 'alpha', 'fuzz/missing.bin']
  await assert.rejects(() => fuzzModule.main(), /Fuzz replay input is missing/)

  // Replay succeeds with FUZZ_TOOLCHAIN and FUZZ_TARGET_TRIPLE overrides
  resetState()
  state.safeProcessEnv = () => ({
    FUZZ_TARGET_TRIPLE: 'x86_64-unknown-linux-gnu',
    FUZZ_TOOLCHAIN: 'nightly-2025-01-01',
  })
  state.getScriptArgs = () => [
    '--run-lane',
    'rust',
    'replay',
    'beta',
    'fuzz/artifacts/crash-1',
  ]
  assert.equal(await fuzzModule.main(), 0)
  assert.equal(state.spawnCalls.length, 1)
  assert.deepEqual(state.spawnCalls[0]?.args, [
    'run',
    'nightly-2025-01-01',
    'cargo',
    'fuzz',
    'run',
    '--target',
    'x86_64-unknown-linux-gnu',
    'beta',
    '--',
    '-runs=1',
    `-dict=${path.join(TEST_REPO_ROOT, 'fuzz', 'fuzz.dict')}`,
    '-print_final_stats=1',
    '-timeout=10',
    '-rss_limit_mb=2048',
    'fuzz/artifacts/crash-1',
  ])

  // Run all targets with custom duration; stops on non-zero target exit code
  resetState()
  state.getScriptArgs = () => ['rust', 'all', '120']
  state.spawnHandler = call => {
    if (call.args.includes('-vV')) {
      return {
        code: 0,
        signal: null,
        stderr: '',
        stdout: 'host: aarch64-apple-darwin\n',
      }
    }
    return {
      code: call.args.includes('alpha') ? 2 : 0,
      signal: null,
      stderr: '',
      stdout: '',
    }
  }
  assert.equal(await fuzzModule.main(), 2)
  assert.equal(state.spawnCalls.length, 2)

  // Single target returns null code -> coalesces to 1
  resetState()
  state.safeProcessEnv = () => ({ FUZZ_TARGET_TRIPLE: 'aarch64-apple-darwin' })
  state.getScriptArgs = () => ['rust', 'alpha']
  state.spawnHandler = () => ({
    code: null,
    signal: 'SIGINT',
    stderr: '',
    stdout: '',
  })
  assert.equal(await fuzzModule.main(), 1)

  // All targets succeed via rustHost discovery
  resetState()
  state.getScriptArgs = () => ['rust']
  state.spawnHandler = call => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: call.args.includes('-vV') ? 'host: aarch64-apple-darwin\n' : '',
  })
  assert.equal(await fuzzModule.main(), 0)
  assert.equal(state.spawnCalls.length, 3)
})

test('CLI entrypoint responds to --describe --json, --help, and mocked spawn via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fuzz-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [FUZZ_SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'fuzz.mts',
  )

  const helpRun = spawnSync(process.execPath, [FUZZ_SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run test:fuzz/)

  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ scripts: { 'test:fuzz:js': 'node fuzz.mjs' } }),
  )

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const childMock = path.join(dir, 'child-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoDir)}\n`,
  )
  writeFileSync(
    childMock,
    `export async function spawn(command, args) {
  process.stdout.write(JSON.stringify({ args, command }) + '\\n')
  return { code: 0, signal: null, stderr: '', stdout: '' }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(FUZZ_SCRIPT_URL)}) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preload, FUZZ_SCRIPT_PATH],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.match(cliRun.stdout, /fuzz: test:fuzz:js/)
  assert.match(cliRun.stdout, /"command":"pnpm"/)
})
