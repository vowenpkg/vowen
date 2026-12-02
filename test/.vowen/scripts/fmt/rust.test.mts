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

interface RustMockState {
  buildPinnedSpawn: (
    manifestDir: string,
    cargoArgs: readonly string[],
    stopDir?: string,
  ) => { args: string[]; command: string; pinned: boolean }
  buildPinnedToolchainEnvironment: (
    manifestDir: string,
    options?: { stopDir?: string },
  ) => NodeJS.ProcessEnv | undefined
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
  scriptStdio: (stdio: unknown) => unknown
  setRepoRoot: (value: string) => void
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fmt/rust.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fmt.rust.mocks')

const state: RustMockState = {
  buildPinnedSpawn: (manifestDir, cargoArgs) => ({
    args: [...cargoArgs],
    command: 'cargo',
    pinned: Boolean(manifestDir && false),
  }),
  buildPinnedToolchainEnvironment: () => undefined,
  findWorkspaceManifests: () => [],
  isMainModule: () => true,
  logs: {
    fail: [],
    info: [],
  },
  repoRoot: '/tmp/mock-rust-repo',
  runMainCalls: [],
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
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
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
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const LINT_RUST_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
export function buildPinnedSpawn(manifestDir, cargoArgs, stopDir) {
  return state.buildPinnedSpawn(manifestDir, cargoArgs, stopDir)
}
export function buildPinnedToolchainEnvironment(manifestDir, options) {
  return state.buildPinnedToolchainEnvironment(manifestDir, options)
}
`)

const CARGO_WORKSPACES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
export function findWorkspaceManifests(root) {
  return state.findWorkspaceManifests(root)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.rust.mocks')]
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
      if (specifier === '../lint/rust.mts') {
        return { shortCircuit: true, url: LINT_RUST_MOCK_URL }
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

const rustModule = await import('../../../../.vowen/scripts/fmt/rust.mts')

function resetState(): void {
  state.buildPinnedSpawn = (_manifestDir, cargoArgs) => ({
    args: [...cargoArgs],
    command: 'cargo',
    pinned: false,
  })
  state.buildPinnedToolchainEnvironment = () => undefined
  state.findWorkspaceManifests = () => []
  state.isMainModule = () => true
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.scriptStdio = stdio => stdio
  state.setRepoRoot('/tmp/mock-rust-repo')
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
  assert.match(entry.meta.describe, /cargo fmt/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/fmt\/rust\.mts/)

  state.findWorkspaceManifests = () => []
  entry.fn()
  assert.deepEqual(state.logs.info, [
    'fmt-rust: no Cargo.toml found; nothing to format.',
  ])
})

test('buildCargoFmtArgs and buildCargoFmtSpawnPlan forward check and stopDir options', t => {
  t.after(resetState)

  assert.deepEqual(rustModule.buildCargoFmtArgs('/repo/Cargo.toml'), [
    'fmt',
    '--all',
    '--manifest-path',
    '/repo/Cargo.toml',
  ])
  assert.deepEqual(
    rustModule.buildCargoFmtArgs('/repo/Cargo.toml', { check: false }),
    ['fmt', '--all', '--manifest-path', '/repo/Cargo.toml'],
  )
  assert.deepEqual(
    rustModule.buildCargoFmtArgs('/repo/Cargo.toml', { check: true }),
    ['fmt', '--all', '--manifest-path', '/repo/Cargo.toml', '--check'],
  )

  const seen: Array<{
    cargoArgs: readonly string[]
    manifestDir: string
    stopDir: string | undefined
  }> = []
  state.buildPinnedSpawn = (manifestDir, cargoArgs, stopDir) => {
    seen.push({ cargoArgs, manifestDir, stopDir })
    return {
      args: ['run', 'nightly', 'cargo', ...cargoArgs],
      command: 'rustup',
      pinned: true,
    }
  }

  const plan = rustModule.buildCargoFmtSpawnPlan(
    '/repo/crates/app/Cargo.toml',
    {
      check: true,
      stopDir: '/repo',
    },
  )
  assert.deepEqual(plan, {
    args: [
      'run',
      'nightly',
      'cargo',
      'fmt',
      '--all',
      '--manifest-path',
      '/repo/crates/app/Cargo.toml',
      '--check',
    ],
    command: 'rustup',
    pinned: true,
  })
  assert.deepEqual(seen, [
    {
      cargoArgs: [
        'fmt',
        '--all',
        '--manifest-path',
        '/repo/crates/app/Cargo.toml',
        '--check',
      ],
      manifestDir: '/repo/crates/app',
      stopDir: '/repo',
    },
  ])

  const defaultPlan = rustModule.buildCargoFmtSpawnPlan('/repo/Cargo.toml')
  assert.equal(defaultPlan.pinned, true)
  assert.equal(seen[1]?.stopDir, undefined)
})

test('main handles empty manifests, pinned rewrite runs, and failures', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const root = '/tmp/mock-rust-repo'
  const m1 = `${root}/Cargo.toml`
  const m2 = `${root}/tools/Cargo.toml`

  // 1. Empty manifests
  resetState()
  state.setRepoRoot(root)
  rustModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.deepEqual(state.logs.info, [
    'fmt-rust: no Cargo.toml found; nothing to format.',
  ])

  // 2. Clean run over multiple workspaces with pinned env
  resetState()
  state.setRepoRoot(root)
  state.findWorkspaceManifests = () => [m1, m2]
  state.buildPinnedSpawn = (_dir, cargoArgs) => ({
    args: ['run', '1.80.0', 'cargo', ...cargoArgs],
    command: 'rustup',
    pinned: true,
  })
  state.buildPinnedToolchainEnvironment = dir => ({
    PATH: `${dir}/bin`,
  })
  process.exitCode = 0
  rustModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 2)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: ['run', '1.80.0', 'cargo', 'fmt', '--all', '--manifest-path', m1],
    command: 'rustup',
    options: {
      cwd: root,
      env: { PATH: `${root}/bin` },
      stdio: 'inherit',
    },
  })
  assert.deepEqual(state.spawnSyncCalls[1]?.options, {
    cwd: `${root}/tools`,
    env: { PATH: `${root}/tools/bin` },
    stdio: 'inherit',
  })
  assert.deepEqual(state.logs.info, [
    'fmt-rust: cargo fmt --all (Cargo.toml)',
    'fmt-rust: cargo fmt --all (tools/Cargo.toml)',
    'fmt-rust: clean.',
  ])

  // 3. Failure in one workspace propagates non-zero exitCode
  resetState()
  state.setRepoRoot(root)
  state.findWorkspaceManifests = () => [m1, m2]
  state.spawnSyncHandler = call => ({
    status: call.options.cwd === `${root}/tools` ? 1 : 0,
  })
  process.exitCode = 0
  rustModule.main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(state.logs.fail, ['fmt-rust: cargo fmt failed.'])
})

test('CLI entrypoint responds to --describe --json, --help, and --check via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-rust-cli-'))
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
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/fmt\/rust\.mts/)

  const preload = path.join(dir, 'preload.mjs')
  const mockChild = path.join(dir, 'mock-child.mjs')
  const mockEco = path.join(dir, 'mock-eco.mjs')
  const mockLintRust = path.join(dir, 'mock-lint-rust.mjs')
  const mockPaths = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync(command, args) {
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
    mockLintRust,
    `export function buildPinnedSpawn(_dir, cargoArgs) {
  return { command: 'cargo', args: [...cargoArgs], pinned: false }
}
export function buildPinnedToolchainEnvironment() {
  return undefined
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
      if (specifier === '../lint/rust.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockLintRust).href)} }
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
  assert.match(checkPass.stdout, /fmt-rust: clean\./)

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
  assert.match(checkFail.stderr, /fmt-rust: formatting drift found\./)
})
