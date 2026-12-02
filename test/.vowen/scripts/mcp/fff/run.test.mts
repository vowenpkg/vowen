import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'mcp/fff/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.mcpFffRunMocks')

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
}

const mockState: MockState = {
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fff-run-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpFffRunMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:fff-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpFffRunMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function scriptStdio(stdio) {
            return stdio
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:fff-run-child-process' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fff-run-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  FFF_CACHED_FILES,
  FFF_RUNTIME_WORKERS,
  fffMcpArgs,
  fffMcpEnv,
  main,
  rackedFffPath,
  resolveFffCommand,
} = await import('../../../../../.vowen/scripts/mcp/fff/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.scriptArgs = []
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

test('fffMcpArgs prepends defaults unless already present before --', () => {
  assert.deepEqual(fffMcpArgs([]), ['--no-update-check', '--no-warmup'])
  assert.deepEqual(fffMcpArgs(['--no-update-check', '--watch']), [
    '--no-warmup',
    '--no-update-check',
    '--watch',
  ])
  assert.deepEqual(fffMcpArgs(['--no-warmup', '--', '--no-update-check']), [
    '--no-update-check',
    '--no-warmup',
    '--',
    '--no-update-check',
  ])
})

test('fffMcpEnv populates node on PATH and default runtime limits', () => {
  const nodeDir = path.dirname(process.execPath)
  const emptyEnv = fffMcpEnv({})
  assert.equal(emptyEnv['FFF_MAX_CACHED_FILES'], String(FFF_CACHED_FILES))
  assert.equal(emptyEnv['TOKIO_WORKER_THREADS'], String(FFF_RUNTIME_WORKERS))
  assert.equal(emptyEnv['PATH'], nodeDir)

  const customEnv = fffMcpEnv({
    FFF_MAX_CACHED_FILES: '128',
    PATH: '/usr/bin',
    TOKIO_WORKER_THREADS: '4',
  })
  assert.equal(customEnv['FFF_MAX_CACHED_FILES'], '128')
  assert.equal(customEnv['TOKIO_WORKER_THREADS'], '4')
  assert.equal(customEnv['PATH'], `${nodeDir}${path.delimiter}/usr/bin`)

  const defaultEnv = fffMcpEnv()
  assert.ok(typeof defaultEnv['FFF_MAX_CACHED_FILES'] === 'string')
  assert.ok(typeof defaultEnv['TOKIO_WORKER_THREADS'] === 'string')
})

test('rackedFffPath and resolveFffCommand resolve racked binary or fallback', t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'fff-run-home-'))
  t.after(() => rmSync(home, { force: true, recursive: true }))

  assert.equal(
    rackedFffPath(),
    path.join(os.homedir(), '.vowen', '_vowen', 'bin', 'fff-mcp'),
  )
  const expected = path.join(home, '.vowen', '_vowen', 'bin', 'fff-mcp')
  assert.equal(rackedFffPath({ home }), expected)

  assert.equal(resolveFffCommand({ exists: () => false, home }), 'fff-mcp')
  assert.equal(resolveFffCommand({ exists: () => true, home }), expected)

  mkdirSync(path.dirname(expected), { recursive: true })
  writeFileSync(expected, '')
  assert.equal(resolveFffCommand({ home }), expected)
  assert.equal(typeof resolveFffCommand(), 'string')
})

test('main forwards args, returns child exit code, and reports spawn errors', async t => {
  resetMocks()
  mockState.scriptArgs = ['--no-watch', '/tmp/project']
  assert.equal(await main(), 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    '--no-update-check',
    '--no-warmup',
    '--no-watch',
    '/tmp/project',
  ])
  assert.equal(mockState.spawnCalls[0]?.options['stdio'], 'inherit')
  assert.equal(mockState.spawnCalls[0]?.options['throws'], false)

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 7,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.equal(await main(), 7)

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: null,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.equal(await main(), 1)

  resetMocks()
  const stderrChunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  mockState.spawnHandler = async () => {
    throw new Error('ENOENT')
  }
  assert.equal(await main(), 1)
  assert.match(
    stderrChunks.join(''),
    /mcp\/fff: could not start the fff MCP server\./,
  )
})

test('run.mts CLI entrypoint handles --describe, --help, and isMainModule run', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fff-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /fff MCP server/)

  const helpRun = spawnSync(process.execPath, [RUN_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/mcp\/fff\/run\.mts/,
  )

  const childMockPath = path.join(dir, 'child-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    childMockPath,
    `export function spawn(command, args) {
  process.stdout.write(JSON.stringify({ command, args }) + '\\n')
  return Promise.resolve({ code: 0, signal: null, stdout: '', stderr: '' })
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(RUN_URL)}
const childMockUrl = ${JSON.stringify(pathToFileURL(childMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../../process/child-process.mts') {
      return { shortCircuit: true, url: childMockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--no-watch'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const spawned = JSON.parse(cliRun.stdout) as {
    command: string
    args: string[]
  }
  assert.ok(spawned.command.endsWith('fff-mcp'))
  assert.deepEqual(spawned.args, [
    '--no-update-check',
    '--no-warmup',
    '--no-watch',
  ])
})
