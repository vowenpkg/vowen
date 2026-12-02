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
  error?: unknown
  status: number | null
  stderr?: string
  stdout: string
}

interface GoMockState {
  findGoModuleDirs: (repoRoot: string) => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: {
    error: string[]
    fail: string[]
    info: string[]
  }
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (value: string) => void
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fmt/go.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fmt.go.mocks')

const state: GoMockState = {
  findGoModuleDirs: () => [],
  isMainModule: () => true,
  logs: {
    error: [],
    fail: [],
    info: [],
  },
  repoRoot: '/tmp/mock-go-repo',
  runMainCalls: [],
  setRepoRoot: () => {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.logs.error.push(String(message)) },
    fail(message) { state.logs.fail.push(String(message)) },
    info(message) { state.logs.info.push(String(message)) },
  }
}
`)

const GO_WORKSPACES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export function findGoModuleDirs(repoRoot) {
  return state.findGoModuleDirs(repoRoot)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.go.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => {
  state.repoRoot = value
  REPO_ROOT = value
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === SCRIPT_URL ||
      context.parentURL === `${SCRIPT_URL}?check=1`
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../eco/go-workspaces.mts') {
        return { shortCircuit: true, url: GO_WORKSPACES_MOCK_URL }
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

const goModule = await import('../../../../.vowen/scripts/fmt/go.mts')

function resetState(): void {
  state.findGoModuleDirs = () => []
  state.isMainModule = () => true
  state.logs.error.length = 0
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.setRepoRoot('/tmp/mock-go-repo')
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
  assert.match(entry.meta.describe, /gofmt/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/fmt\/go\.mts/)
  state.findGoModuleDirs = () => []
  state.logs.info.length = 0
  entry.fn()
  assert.deepEqual(state.logs.info, [
    'fmt-go: no go.mod found; nothing to format.',
  ])
})

test('buildGofmtArgs and parseGofmtDrift work', () => {
  assert.deepEqual(goModule.buildGofmtArgs(), ['-l', '-w', '.'])
  assert.deepEqual(goModule.buildGofmtArgs({ check: false }), ['-l', '-w', '.'])
  assert.deepEqual(goModule.buildGofmtArgs({ check: true }), ['-l', '.'])

  assert.deepEqual(goModule.parseGofmtDrift(''), [])
  assert.deepEqual(goModule.parseGofmtDrift('  a.go \r\n\n  sub/b.go  \n   '), [
    'a.go',
    'sub/b.go',
  ])
})

test('main handles empty modules, ENOENT gofmt, and rewrite mode', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const root = '/tmp/mock-go-repo'
  const sub = '/tmp/mock-go-repo/cmd/app'

  // 1. No modules found
  resetState()
  state.setRepoRoot(root)
  goModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.deepEqual(state.logs.info, [
    'fmt-go: no go.mod found; nothing to format.',
  ])

  // 2. gofmt ENOENT skips loudly and returns immediately
  resetState()
  state.setRepoRoot(root)
  state.findGoModuleDirs = () => [root, sub]
  const enoent = Object.assign(new Error('spawn gofmt ENOENT'), {
    code: 'ENOENT',
  })
  state.spawnSyncHandler = () => ({ error: enoent, status: null, stdout: '' })
  goModule.main()
  assert.equal(state.spawnSyncCalls.length, 1)
  assert.match(state.logs.info[1] ?? '', /gofmt is not on PATH; skipping/)

  // 3. Clean run across root and nested module
  resetState()
  state.setRepoRoot(root)
  state.findGoModuleDirs = () => [root, sub]
  state.spawnSyncHandler = () => ({
    error: new Error('non-enoent'),
    status: 0,
    stderr: '',
    stdout: '',
  })
  process.exitCode = 0
  goModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 2)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: ['-l', '-w', '.'],
    command: 'gofmt',
    options: { cwd: root, encoding: 'utf8' },
  })
  assert.deepEqual(state.spawnSyncCalls[1]?.options, {
    cwd: sub,
    encoding: 'utf8',
  })
  assert.equal(state.logs.info[0], 'fmt-go: gofmt -l -w . (.)')
  assert.equal(state.logs.info[1], 'fmt-go: gofmt -l -w . (cmd/app)')
  assert.equal(state.logs.info[2], 'fmt-go: clean.')

  // 4. Rewrite mode with reformatted files and failure (with and without stderr)
  resetState()
  state.setRepoRoot(root)
  state.findGoModuleDirs = () => [root, sub]
  state.spawnSyncHandler = call => {
    if (call.options.cwd === root) {
      return { status: 0, stderr: '', stdout: 'main.go\n' }
    }
    return { status: 2, stderr: 'syntax error', stdout: '' }
  }
  process.exitCode = 0
  goModule.main()
  assert.equal(process.exitCode, 1)
  assert.ok(state.logs.info.includes(`fmt-go: reformatted ${root}/main.go`))
  assert.deepEqual(state.logs.error, ['syntax error'])
  assert.deepEqual(state.logs.fail, ['fmt-go: gofmt failed.'])

  // Failure without stderr
  resetState()
  state.setRepoRoot(root)
  state.findGoModuleDirs = () => [root]
  state.spawnSyncHandler = () => ({ status: 2, stderr: '', stdout: '' })
  process.exitCode = 0
  goModule.main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(state.logs.error, [])
  assert.deepEqual(state.logs.fail, ['fmt-go: gofmt failed.'])
})

test('CLI entrypoint responds to --describe --json, --help, and --check via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-go-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'go.mts',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/fmt\/go\.mts/)

  const preload = path.join(dir, 'preload.mjs')
  const mockChild = path.join(dir, 'mock-child.mjs')
  const mockEco = path.join(dir, 'mock-eco.mjs')
  const mockPaths = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync() {
  return { status: 0, stdout: 'a.go\\n', stderr: '' }
}
`,
  )
  writeFileSync(
    mockEco,
    `export function findGoModuleDirs() {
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
      if (specifier === '../eco/go-workspaces.mts') {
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

  const checkRun = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--check'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(checkRun.status, 1)
  assert.match(checkRun.stderr, /fmt-go: drift in/)
})
