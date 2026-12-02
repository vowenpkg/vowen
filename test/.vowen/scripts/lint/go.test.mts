import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  error?: NodeJS.ErrnoException
  status: number | null
}

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface GoMockState {
  findGoModuleDirs: (repoRoot: string) => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: LogCall[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  scriptStdio: (stdio: unknown) => unknown
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => SpawnResultLike
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/go.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.lintGoMocks')

const state: GoMockState = {
  findGoModuleDirs: () => [],
  isMainModule: () => true,
  logs: [],
  repoRoot: '/mock-go-repo',
  runMainCalls: [],
  scriptStdio: stdio => stdio,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export function getScriptLogger() {
  const push = level => message => state.logs.push({ level, message: String(message) })
  return {
    error: push('error'),
    fail: push('fail'),
    info: push('info'),
    log: push('log'),
    warn: push('warn'),
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio(stdio)
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnCalls.push(call)
  return state.spawnHandler(call)
}
`)

const GO_WORKSPACES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export function findGoModuleDirs(repoRoot) {
  return state.findGoModuleDirs(repoRoot)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintGoMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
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
      if (specifier === '../eco/go-workspaces.mts') {
        return { shortCircuit: true, url: GO_WORKSPACES_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { buildGolangciArgs, main } =
  await import('../../../../.vowen/scripts/lint/go.mts')

function resetState(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = undefined
  state.logs.length = 0
  state.spawnCalls.length = 0
  state.findGoModuleDirs = () => []
  state.scriptStdio = stdio => stdio
  state.spawnHandler = () => ({ status: 0 })
}

test('entrypoint guard registers main with SCRIPT_META', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe: 'runs golangci-lint over every first-party Go module in the tree',
    help: `Usage: node .vowen/scripts/lint/go.mts [flags]

  --fix  apply golangci-lint's machine-applicable autofixes`,
    json: 'result',
  })

  resetState(t)
  entry.fn()
  assert.deepEqual(state.logs, [
    { level: 'info', message: 'lint-go: no go.mod found; nothing to lint.' },
  ])
})

test('buildGolangciArgs toggles --fix flag', () => {
  assert.deepEqual(buildGolangciArgs(), ['run'])
  assert.deepEqual(buildGolangciArgs({}), ['run'])
  assert.deepEqual(buildGolangciArgs({ fix: false }), ['run'])
  assert.deepEqual(buildGolangciArgs({ fix: true }), ['run', '--fix'])
})

test('main returns early when no Go modules are discovered', t => {
  resetState(t)
  main()

  assert.equal(state.spawnCalls.length, 0)
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [
    { level: 'info', message: 'lint-go: no go.mod found; nothing to lint.' },
  ])
})

test('main runs golangci-lint across root and nested modules and reports clean', t => {
  resetState(t)
  const nestedDir = path.join(state.repoRoot, 'services', 'api')
  state.findGoModuleDirs = () => [state.repoRoot, nestedDir]
  state.scriptStdio = () => ['inherit', 2, 'inherit']

  main()

  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.spawnCalls, [
    {
      command: 'golangci-lint',
      args: ['run'],
      options: { cwd: state.repoRoot, stdio: ['inherit', 2, 'inherit'] },
    },
    {
      command: 'golangci-lint',
      args: ['run'],
      options: { cwd: nestedDir, stdio: ['inherit', 2, 'inherit'] },
    },
  ])
  assert.deepEqual(state.logs, [
    { level: 'info', message: 'lint-go: golangci-lint run (.)' },
    { level: 'info', message: 'lint-go: golangci-lint run (services/api)' },
    { level: 'info', message: 'lint-go: clean.' },
  ])
})

test('main skips loudly and exits cleanly when golangci-lint is not on PATH (ENOENT)', t => {
  resetState(t)
  const modA = path.join(state.repoRoot, 'mod-a')
  const modB = path.join(state.repoRoot, 'mod-b')
  state.findGoModuleDirs = () => [modA, modB]
  const enoent = Object.assign(new Error('spawn golangci-lint ENOENT'), {
    code: 'ENOENT',
  }) as NodeJS.ErrnoException
  state.spawnHandler = () => ({ error: enoent, status: null })

  main()

  assert.equal(process.exitCode, undefined)
  assert.equal(state.spawnCalls.length, 1)
  assert.deepEqual(state.logs, [
    { level: 'info', message: 'lint-go: golangci-lint run (mod-a)' },
    {
      level: 'info',
      message:
        'lint-go: golangci-lint is not on PATH; skipping.\n' +
        '  Fix: pnpm run setup:go, or install golangci-lint directly ' +
        '(https://golangci-lint.run/welcome/install/ or `brew install golangci-lint`).',
    },
  ])
})

test('main continues across modules and sets exitCode 1 on lint findings or non-ENOENT errors', t => {
  resetState(t)
  const modA = path.join(state.repoRoot, 'mod-a')
  const modB = path.join(state.repoRoot, 'mod-b')
  state.findGoModuleDirs = () => [modA, modB]
  const eacces = Object.assign(new Error('spawn golangci-lint EACCES'), {
    code: 'EACCES',
  }) as NodeJS.ErrnoException
  state.spawnHandler = call =>
    call.options['cwd'] === modA ? { error: eacces, status: 1 } : { status: 0 }

  main()

  assert.equal(process.exitCode, 1)
  assert.equal(state.spawnCalls.length, 2)
  assert.deepEqual(state.logs, [
    { level: 'info', message: 'lint-go: golangci-lint run (mod-a)' },
    { level: 'info', message: 'lint-go: golangci-lint run (mod-b)' },
    {
      level: 'fail',
      message:
        'lint-go: golangci-lint findings. Fix: node .vowen/scripts/lint/go.mts --fix (autofixes only; the rest are hand fixes).',
    },
  ])
})

test('CLI --fix mode passes --fix and reports --fix failure message', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-go-fix-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const logPath = path.join(dir, 'events.jsonl')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
import { appendFileSync } from 'node:fs'

const SCRIPT_URL = ${JSON.stringify(SCRIPT_URL)}

function inlineModule(source) {
  return 'data:text/javascript,' + encodeURIComponent(source)
}

const SCRIPT_OUTPUT_URL = inlineModule(\`
import { appendFileSync } from 'node:fs'
function emit(level) {
  return message => appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify({ kind: 'log', level, message }) + '\\\\n')
}
export function getScriptLogger() {
  return { info: emit('info'), log: emit('log'), warn: emit('warn'), error: emit('error'), fail: emit('fail') }
}
export function scriptStdio(stdio) { return stdio }
\`)

const CHILD_PROCESS_URL = inlineModule(\`
import { appendFileSync } from 'node:fs'
export function spawnSync(command, args = [], options = {}) {
  appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify({ kind: 'spawn', command, args, cwd: options.cwd }) + '\\\\n')
  return { status: Number(process.env.TEST_SPAWN_STATUS ?? '0') }
}
\`)

const GO_WORKSPACES_URL = inlineModule(\`
export function findGoModuleDirs(repoRoot) {
  return [repoRoot]
}
\`)

const PATHS_URL = inlineModule(\`
export const REPO_ROOT = process.env.TEST_REPO_ROOT
\`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') return { shortCircuit: true, url: SCRIPT_OUTPUT_URL }
      if (specifier === '../process/child-process.mts') return { shortCircuit: true, url: CHILD_PROCESS_URL }
      if (specifier === '../eco/go-workspaces.mts') return { shortCircuit: true, url: GO_WORKSPACES_URL }
      if (specifier === '../paths.mts') return { shortCircuit: true, url: PATHS_URL }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const failRun = nodeSpawnSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--fix'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        TEST_LOG_PATH: logPath,
        TEST_REPO_ROOT: dir,
        TEST_SPAWN_STATUS: '1',
      },
      timeout: 15_000,
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
  const events = readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as Record<string, unknown>)
  assert.deepEqual(events, [
    {
      kind: 'log',
      level: 'info',
      message: 'lint-go: golangci-lint run --fix (.)',
    },
    {
      kind: 'spawn',
      command: 'golangci-lint',
      args: ['run', '--fix'],
      cwd: dir,
    },
    {
      kind: 'log',
      level: 'fail',
      message: 'lint-go: golangci-lint --fix failed.',
    },
  ])
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-go-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'go.mts')
  assert.equal(
    parsed.description,
    'runs golangci-lint over every first-party Go module in the tree',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/lint\/go\.mts/)
})
