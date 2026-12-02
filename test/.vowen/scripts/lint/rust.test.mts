import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CARGO_FIXIT_VERSION } from '../../../../.vowen/scripts/eco/rust/tool-pins.mts'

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

interface LintRustMockState {
  envValue: (key: string) => string | undefined
  findWorkspaceManifests: (root: string) => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: {
    fail: string[]
    info: string[]
  }
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  safeProcessEnv: () => NodeJS.ProcessEnv | undefined
  scriptStdio: (stdio: unknown) => unknown
  setRepoRoot: (value: string) => void
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/rust.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.lint.rust.mocks')

const state: LintRustMockState = {
  envValue: () => '/usr/bin',
  findWorkspaceManifests: () => [],
  isMainModule: () => true,
  logs: {
    fail: [],
    info: [],
  },
  repoRoot: '/tmp/mock-lint-rust-repo',
  runMainCalls: [],
  safeProcessEnv: () => ({ FOO: 'bar', PATH: '/usr/bin' }),
  scriptStdio: stdio => stdio,
  setRepoRoot: () => {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function getScriptLogger() {
  return {
    fail(message) { state.logs.fail.push(String(message)) },
    info(message) { state.logs.info.push(String(message)) },
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio(stdio)
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const ENV_REWIRE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function getEnvValue(key) {
  return state.envValue(key)
}
export function safeProcessEnv() {
  return state.safeProcessEnv()
}
`)

const CARGO_WORKSPACES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function findWorkspaceManifests(root) {
  return state.findWorkspaceManifests(root)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.rust.mocks')]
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
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../env/rewire.mts') {
        return { shortCircuit: true, url: ENV_REWIRE_MOCK_URL }
      }
      if (specifier === '../eco/cargo-workspaces.mts') {
        return { shortCircuit: true, url: CARGO_WORKSPACES_MOCK_URL }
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

const rustModule = await import('../../../../.vowen/scripts/lint/rust.mts')

function resetState(): void {
  state.envValue = () => '/usr/bin'
  state.findWorkspaceManifests = () => []
  state.isMainModule = () => true
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.safeProcessEnv = () => ({ FOO: 'bar', PATH: '/usr/bin' })
  state.scriptStdio = stdio => stdio
  state.setRepoRoot('/tmp/mock-lint-rust-repo')
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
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
  assert.match(entry.meta.describe, /cargo clippy/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/lint\/rust\.mts/)

  state.findWorkspaceManifests = () => []
  entry.fn()
  assert.deepEqual(state.logs.info, [
    'lint-rust: no Cargo.toml found; nothing to lint.',
  ])
})

test('Clippy wrapper pins dependency resolution to Cargo.lock', () => {
  const args = rustModule.buildCargoClippyArgs('crates/app/Cargo.toml')
  assert.deepEqual(args.slice(0, 3), ['clippy', '--locked', '--workspace'])
  assert.ok(args.includes('--all-targets'))
  assert.ok(args.includes('crates/app/Cargo.toml'))
  assert.deepEqual(args.slice(-2), ['-D', 'warnings'])
})

test('Clippy fix mode keeps lock enforcement before its compiler args', () => {
  const args = rustModule.buildCargoClippyArgs('Cargo.toml', { fix: true })
  assert.ok(args.includes('--locked'))
  assert.ok(args.includes('--fix'))
  assert.ok(args.includes('--allow-dirty'))
  assert.ok(args.includes('--allow-staged'))
  assert.ok(args.indexOf('--locked') < args.indexOf('--'))
})

test('buildCargoFixitArgs and cargoFixitAvailable check fixit arguments and probe', t => {
  t.after(resetState)

  assert.deepEqual(rustModule.buildCargoFixitArgs('crates/app/Cargo.toml'), [
    'fixit',
    '--clippy',
    '--workspace',
    '--all-targets',
    '--manifest-path',
    'crates/app/Cargo.toml',
    '--allow-dirty',
    '--allow-staged',
  ])

  state.spawnSyncHandler = () => ({ status: 0 })
  assert.equal(rustModule.cargoFixitAvailable(), true)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: ['fixit', '--version'],
    command: 'cargo',
    options: { stdio: 'pipe' },
  })

  state.spawnSyncHandler = () => ({ status: 1 })
  assert.equal(rustModule.cargoFixitAvailable(), false)
})

test('readPinnedChannel walks up to stopDir and handles invalid or missing pins', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-rust-pin-'))
  const outsideDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-lint-rust-outside-'),
  )
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
    resetState()
  })

  const nested = path.join(root, 'crates', 'app')
  mkdirSync(nested, { recursive: true })

  // No pin up to stopDir
  assert.equal(rustModule.readPinnedChannel(nested, root), undefined)

  // Unrelated rust-toolchain.toml without channel falls through to parent/stopDir
  writeFileSync(path.join(nested, 'rust-toolchain.toml'), '[toolchain]\n')
  assert.equal(rustModule.readPinnedChannel(nested, root), undefined)

  // Pin at stopDir is honored
  writeFileSync(
    path.join(root, 'rust-toolchain.toml'),
    '[toolchain]\nchannel = "nightly-2025-01-01"\n',
  )
  assert.equal(rustModule.readPinnedChannel(nested, root), 'nightly-2025-01-01')

  // Nearest pin wins
  writeFileSync(
    path.join(nested, 'rust-toolchain.toml'),
    "[toolchain]\nchannel = '1.84.0'\n",
  )
  assert.equal(rustModule.readPinnedChannel(nested, root), '1.84.0')

  // Walking outside stopDir reaches filesystem root safely
  const unpinnedDir = path.join(outsideDir, 'sub')
  mkdirSync(unpinnedDir, { recursive: true })
  state.setRepoRoot(path.join(root, 'missing-root'))
  assert.equal(rustModule.readPinnedChannel(unpinnedDir), undefined)
})

test('buildPinnedToolchainPath, buildPinnedToolchainEnvironment, and buildPinnedSpawn handle pinned and unpinned cases', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-rust-env-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    resetState()
  })

  assert.equal(
    rustModule.buildPinnedToolchainPath('/tc/bin', '/usr/bin'),
    `/tc/bin${path.delimiter}/usr/bin`,
  )
  assert.equal(
    rustModule.buildPinnedToolchainPath('/tc/bin', undefined),
    '/tc/bin',
  )

  // Unpinned workspace
  assert.equal(
    rustModule.buildPinnedToolchainEnvironment(root, { stopDir: root }),
    undefined,
  )
  assert.deepEqual(rustModule.buildPinnedSpawn(root, ['clippy'], root), {
    args: ['clippy'],
    command: 'cargo',
    pinned: false,
  })

  // Pinned workspace
  writeFileSync(
    path.join(root, 'rust-toolchain.toml'),
    '[toolchain]\nchannel = "1.83.0"\n',
  )
  assert.deepEqual(rustModule.buildPinnedSpawn(root, ['clippy'], root), {
    args: ['run', '1.83.0', 'cargo', 'clippy'],
    command: 'rustup',
    pinned: true,
  })

  state.spawnSyncHandler = () => ({
    status: 0,
    stdout: '/toolchains/1.83.0/bin/rustc\n',
  })
  assert.deepEqual(
    rustModule.buildPinnedToolchainEnvironment(root, { stopDir: root }),
    {
      FOO: 'bar',
      PATH: `/toolchains/1.83.0/bin${path.delimiter}/usr/bin`,
    },
  )

  // Undefined safeProcessEnv() and undefined PATH
  state.safeProcessEnv = () => undefined
  state.envValue = () => undefined
  assert.deepEqual(
    rustModule.buildPinnedToolchainEnvironment(root, { stopDir: root }),
    {
      PATH: '/toolchains/1.83.0/bin',
    },
  )

  // rustup failure throws descriptive error
  state.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  assert.throws(
    () => rustModule.buildPinnedToolchainEnvironment(root, { stopDir: root }),
    /Pinned Rust compiler path could not be resolved/,
  )

  state.spawnSyncHandler = () => ({ status: 0, stdout: '   \n' })
  assert.throws(
    () => rustModule.buildPinnedToolchainEnvironment(root, { stopDir: root }),
    /Pinned Rust compiler path could not be resolved/,
  )
})

test('main runs clippy over unpinned and pinned workspaces and reports failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-rust-main-'))
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(dir, { recursive: true, force: true })
    resetState()
  })

  const pinnedDir = path.join(dir, 'crates', 'pinned')
  const unpinnedDir = path.join(dir, 'crates', 'unpinned')
  mkdirSync(pinnedDir, { recursive: true })
  mkdirSync(unpinnedDir, { recursive: true })
  writeFileSync(
    path.join(pinnedDir, 'rust-toolchain.toml'),
    '[toolchain]\nchannel = "1.82.0"\n',
  )
  const m1 = path.join(pinnedDir, 'Cargo.toml')
  const m2 = path.join(unpinnedDir, 'Cargo.toml')

  // 1. Empty manifests
  resetState()
  state.setRepoRoot(dir)
  rustModule.main()
  assert.deepEqual(state.logs.info, [
    'lint-rust: no Cargo.toml found; nothing to lint.',
  ])

  // 2. Clean run with pinned + unpinned manifests
  resetState()
  state.setRepoRoot(dir)
  state.findWorkspaceManifests = () => [m1, m2]
  state.spawnSyncHandler = call => {
    if (call.command === 'rustup' && call.args[0] === 'which') {
      return { status: 0, stdout: '/toolchains/1.82.0/bin/rustc\n' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  process.exitCode = 0
  rustModule.main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.logs.info, [
    'lint-rust: cargo clippy --workspace (crates/pinned/Cargo.toml)',
    'lint-rust: cargo clippy --workspace (crates/unpinned/Cargo.toml) [UNPINNED — no rust-toolchain.toml channel]',
    'lint-rust: clean.',
  ])

  // 3. Non-zero clippy exit sets exitCode = 1
  resetState()
  state.setRepoRoot(dir)
  state.findWorkspaceManifests = () => [m2]
  state.spawnSyncHandler = () => ({ status: 1, stdout: '', stderr: '' })
  process.exitCode = 0
  rustModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(state.logs.fail[0] ?? '', /lint-rust: clippy findings\./)
})

test('CLI entrypoint responds to --describe --json, --help, and --fix modes via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-rust-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'rust.mts',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/lint\/rust\.mts/)

  const preload = path.join(dir, 'preload.mjs')
  const mockChild = path.join(dir, 'mock-child.mjs')
  const mockEco = path.join(dir, 'mock-eco.mjs')
  const mockPaths = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync(command, args = []) {
  if (command === 'cargo' && args[0] === 'fixit' && args[1] === '--version') {
    return { status: Number(process.env.MOCK_FIXIT_PROBE ?? '0'), stdout: '', stderr: '' }
  }
  return { status: Number(process.env.MOCK_STATUS ?? '0'), stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    mockEco,
    `export function findWorkspaceManifests() {
  return [${JSON.stringify(path.join(dir, 'Cargo.toml'))}]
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
      if (specifier === '../eco/cargo-workspaces.mts') {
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

  const fixitPass = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fix'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_FIXIT_PROBE: '0', MOCK_STATUS: '0' },
      timeout: 15_000,
    },
  )
  assert.equal(fixitPass.status, 0, fixitPass.stderr)
  assert.ok(
    fixitPass.stdout.includes(
      `fixit --clippy (cargo-fixit@${CARGO_FIXIT_VERSION})`,
    ),
  )
  assert.match(fixitPass.stdout, /lint-rust: clean\./)

  const clippyFixFail = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fix'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_FIXIT_PROBE: '1', MOCK_STATUS: '1' },
      timeout: 15_000,
    },
  )
  assert.equal(clippyFixFail.status, 1)
  assert.match(clippyFixFail.stdout, /lint-rust: cargo clippy --workspace/)
  assert.match(clippyFixFail.stderr, /lint-rust: cargo clippy --fix failed\./)
})
