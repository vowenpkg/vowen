import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface RunMockState {
  repoRoot: string
  resolveCalls: Array<{
    args: readonly string[]
    config: { env: NodeJS.ProcessEnv; mode?: 'dev' | 'prod'; repoRoot: string }
  }>
  resolveResult: {
    args: string[]
    bin: string
    engine: 'mbx' | 'cargo' | 'blaze'
    env: NodeJS.ProcessEnv
  }
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; heavyJob?: string; help: string; json?: string }
  }>
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnResult: {
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
    stdout: string
  }
  tlsCalls: Array<{ cargo?: boolean }>
  tlsEnv: NodeJS.ProcessEnv
}

const MOCK_KEY = Symbol.for('vowen.test.build.cargoRunMocks')
const mockState: RunMockState = {
  repoRoot: '/tmp/vowen-cargo-run-repo',
  resolveCalls: [],
  resolveResult: {
    args: ['build', '--workspace', '--locked'],
    bin: 'mbx',
    engine: 'mbx',
    env: { MBX_INCREMENTAL: '1' },
  },
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnResult: { code: 0, signal: null, stderr: '', stdout: '' },
  tlsCalls: [],
  tlsEnv: { PATH: '/usr/bin' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'build/cargo/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const TLS_ENV_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/tls-child-env.mts'),
).href
const CARGO_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'build/cargo.mts')).href

const MOCK_URLS = new Map<string, { mockUrl: string; source: string }>([
  [
    CHILD_PROCESS_URL,
    {
      mockUrl: 'mock:cargo-run-child-process',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return Promise.resolve({ ...state.spawnResult, process: {} })
}
`,
    },
  ],
  [
    PATHS_URL,
    {
      mockUrl: 'mock:cargo-run-paths',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export const REPO_ROOT = state.repoRoot
`,
    },
  ],
  [
    IS_MAIN_URL,
    {
      mockUrl: 'mock:cargo-run-is-main',
      source: `
export function isMainModule() {
  return true
}
`,
    },
  ],
  [
    RUN_MAIN_URL,
    {
      mockUrl: 'mock:cargo-run-run-main',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
    },
  ],
  [
    SCRIPT_OUTPUT_URL,
    {
      mockUrl: 'mock:cargo-run-script-output',
      source: `
import * as real from '${SCRIPT_OUTPUT_URL}'
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function scriptStdio(stdio) {
  return real.scriptStdio(stdio, { argv: state.scriptArgs })
}
`,
    },
  ],
  [
    TLS_ENV_URL,
    {
      mockUrl: 'mock:cargo-run-tls-env',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export async function withFilteredTlsChildEnv(callback, options) {
  state.tlsCalls.push(options ?? {})
  return callback(state.tlsEnv)
}
`,
    },
  ],
  [
    CARGO_URL,
    {
      mockUrl: 'mock:cargo-run-cargo',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoRunMocks')]
export async function resolveCargoBuildInvocation(args, config) {
  state.resolveCalls.push({ args, config })
  return state.resolveResult
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_URLS.values()].map(entry => [entry.mockUrl, entry.source]),
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      const entry = MOCK_URLS.get(resolved.url)
      if (entry) {
        return { ...resolved, shortCircuit: true, url: entry.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const { buildCargo } =
  await import('../../../../../.vowen/scripts/build/cargo/run.mts')

function resetMocks(): void {
  mockState.scriptArgs = []
  mockState.resolveCalls.length = 0
  mockState.resolveResult = {
    args: ['build', '--workspace', '--locked'],
    bin: 'mbx',
    engine: 'mbx',
    env: { MBX_INCREMENTAL: '1' },
  }
  mockState.spawnCalls.length = 0
  mockState.spawnResult = { code: 0, signal: null, stderr: '', stdout: '' }
  mockState.tlsCalls.length = 0
  mockState.tlsEnv = { PATH: '/usr/bin' }
}

test('module entrypoint registers SCRIPT_META via runMain when main module', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.fn, buildCargo)
  assert.equal(entry.meta.heavyJob, 'build')
  assert.equal(entry.meta.json, 'result')
})

test('buildCargo validates conflicting modes and invalid --profile values', async () => {
  resetMocks()

  mockState.scriptArgs = ['--dev', '--prod']
  await assert.rejects(() => buildCargo(), /Saw --dev and --prod;/)

  mockState.scriptArgs = ['--profile']
  await assert.rejects(() => buildCargo(), /Cargo profile is missing\./)

  mockState.scriptArgs = ['--profile', '--release']
  await assert.rejects(() => buildCargo(), /Cargo profile is missing\./)

  mockState.scriptArgs = ['--profile=']
  await assert.rejects(() => buildCargo(), /Cargo profile is missing\./)

  mockState.scriptArgs = ['--profile', 'dev', '--profile=custom']
  await assert.rejects(() => buildCargo(), /Cargo profiles are ambiguous\./)

  mockState.scriptArgs = ['--release', '--profile', 'custom']
  await assert.rejects(
    () => buildCargo(),
    /Saw a release flag with --profile custom;/,
  )

  mockState.scriptArgs = ['-r', '--profile=custom']
  await assert.rejects(
    () => buildCargo(),
    /Saw a release flag with --profile custom;/,
  )

  mockState.scriptArgs = ['--dev', '--release']
  await assert.rejects(
    () => buildCargo(),
    /Saw --dev with a release selection;/,
  )

  mockState.scriptArgs = ['--dev', '--profile', 'release']
  await assert.rejects(
    () => buildCargo(),
    /Saw --dev with a release selection;/,
  )

  mockState.scriptArgs = ['--prod', '--profile=custom']
  await assert.rejects(
    () => buildCargo(),
    /Conflicting production profile\. Where: build arguments\. Saw --profile custom;/,
  )
})

test('buildCargo normalizes args, mode, tls env, and spawn exit codes', async () => {
  resetMocks()

  // Empty args default to build --workspace --locked in dev mode.
  mockState.scriptArgs = []
  const emptyRes = await buildCargo()
  assert.equal(emptyRes.exitCode, 0)
  assert.deepEqual(emptyRes.data, { engine: 'mbx', mode: 'dev' })
  assert.deepEqual(mockState.tlsCalls, [{ cargo: true }])
  assert.deepEqual(mockState.resolveCalls[0]!.args, [
    'build',
    '--workspace',
    '--locked',
  ])
  assert.equal(mockState.resolveCalls[0]!.config.mode, 'dev')
  assert.equal(mockState.spawnCalls[0]!.options['stdio'], 'inherit')

  // Toolchain prefix without build subcommand inserts build after +toolchain.
  resetMocks()
  mockState.scriptArgs = ['+nightly', '--package', 'vowen']
  mockState.resolveResult = {
    args: ['+nightly', 'build', '--package', 'vowen'],
    bin: 'cargo',
    engine: 'cargo',
    env: {},
  }
  const toolchainRes = await buildCargo()
  assert.deepEqual(mockState.resolveCalls[0]!.args, [
    '+nightly',
    'build',
    '--package',
    'vowen',
  ])
  assert.equal(toolchainRes.data.engine, 'cargo')

  // Explicit build subcommand with --prod appends --release and --json switches stdio.
  resetMocks()
  mockState.scriptArgs = ['+nightly', 'build', '--prod', '--json']
  mockState.resolveResult = {
    args: ['+nightly', 'build', '--release'],
    bin: 'mbx',
    engine: 'blaze',
    env: {},
  }
  mockState.spawnResult = {
    code: null,
    signal: 'SIGTERM',
    stderr: '',
    stdout: '',
  }
  const prodRes = await buildCargo()
  assert.deepEqual(mockState.resolveCalls[0]!.args, [
    '+nightly',
    'build',
    '--release',
  ])
  assert.equal(mockState.resolveCalls[0]!.config.mode, 'prod')
  assert.deepEqual(mockState.spawnCalls[0]!.options['stdio'], [
    'inherit',
    2,
    'inherit',
  ])
  assert.equal(prodRes.exitCode, 1)
  assert.deepEqual(prodRes.data, { engine: 'blaze', mode: 'prod' })

  // --prod with --profile release does not duplicate --release.
  resetMocks()
  mockState.scriptArgs = ['--prod', '--profile=release']
  await buildCargo()
  assert.deepEqual(mockState.resolveCalls[0]!.args, [
    'build',
    '--profile=release',
  ])
  assert.equal(mockState.resolveCalls[0]!.config.mode, 'prod')
})

test('CLI entrypoint responds to --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(RUN_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:cargo-run-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const res = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as { name: string }
  assert.equal(parsed.name, 'run.mts')
})
