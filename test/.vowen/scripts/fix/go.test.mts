import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const GO_SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fix/go.mts', import.meta.url),
)
const GO_SCRIPT_URL = pathToFileURL(GO_SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fix.go.mocks')

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface GoMockState {
  failCalls: string[]
  infoCalls: string[]
  isMainModule: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
  spawnStatuses: Array<number | null>
  stdioCalls: string[]
}

const state: GoMockState = {
  failCalls: [],
  infoCalls: [],
  isMainModule: true,
  repoRoot: '/mock/go-repo',
  runMainCalls: [],
  spawnCalls: [],
  spawnStatuses: [],
  stdioCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.go.mocks')]
export function scriptStdio(mode) {
  state.stdioCalls.push(mode)
  return mode
}
export function getScriptLogger() {
  return {
    info(message) {
      state.infoCalls.push(message)
    },
    fail(message) {
      state.failCalls.push(message)
    },
  }
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.go.mocks')]
export function spawnSync(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  const status = state.spawnStatuses.length ? state.spawnStatuses.shift() : 0
  return { status }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.go.mocks')]
export function isMainModule() {
  return state.isMainModule
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.go.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.go.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GO_SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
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

const go = await import('../../../../.vowen/scripts/fix/go.mts')

function resetState(): void {
  state.failCalls.length = 0
  state.infoCalls.length = 0
  state.spawnCalls.length = 0
  state.spawnStatuses.length = 0
  state.stdioCalls.length = 0
}

test('planFixGoSteps schedules lint-go --fix before fmt-go', () => {
  assert.deepEqual(go.planFixGoSteps(), [
    {
      args: ['.vowen/scripts/lint/go.mts', '--fix'],
      label: 'lint-go --fix',
    },
    {
      args: ['.vowen/scripts/fmt/go.mts'],
      label: 'fmt-go',
    },
  ])
})

test('main runs both steps and logs clean when all exit 0', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  resetState()
  process.exitCode = 0
  state.spawnStatuses = [0, 0]

  go.main()

  assert.equal(state.spawnCalls.length, 2)
  assert.deepEqual(state.stdioCalls, ['inherit', 'inherit'])
  assert.deepEqual(state.spawnCalls[0], {
    args: ['.vowen/scripts/lint/go.mts', '--fix'],
    command: process.execPath,
    options: { cwd: '/mock/go-repo', stdio: 'inherit' },
  })
  assert.deepEqual(state.failCalls, [])
  assert.deepEqual(state.infoCalls, [
    'fix-go: lint-go --fix (node .vowen/scripts/lint/go.mts --fix)',
    'fix-go: fmt-go (node .vowen/scripts/fmt/go.mts)',
    'fix-go: clean.',
  ])
  assert.equal(process.exitCode, 0)
})

test('main runs fmt-go even when lint-go fails and sets exitCode 1', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  resetState()
  process.exitCode = 0
  state.spawnStatuses = [1, 0]

  go.main()

  assert.equal(state.spawnCalls.length, 2)
  assert.equal(state.failCalls.length, 1)
  assert.match(state.failCalls[0]!, /lint-go --fix or fmt-go failed/)
  assert.equal(process.exitCode, 1)
})

test('entrypoint guard registers main with runMain and executes cleanly', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.match(entry.meta.describe, /Go auto-fix pair/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/fix\/go\.mts/)
  assert.equal(entry.meta.json, 'result')

  resetState()
  state.spawnStatuses = [0, 0]
  entry.fn()
  assert.equal(state.spawnCalls.length, 2)
  assert.ok(state.infoCalls.includes('fix-go: clean.'))
})

test('CLI entrypoint responds to --describe --json in a child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-go-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(preloadPath, '// empty preload smoke check\n')

  const res = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, GO_SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as { name: string }
  assert.equal(parsed.name, 'go.mts')
})
