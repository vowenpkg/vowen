import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface LogCall {
  level: 'log' | 'success'
  message: string
}

interface FindingsMockState {
  args: string[]
  logs: LogCall[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
  spawnResult: { stderr: string | null; stdout: string | null }
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/findings.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.lintFindingsMocks')

const mockState: FindingsMockState = {
  args: [],
  logs: [],
  runMainCalls: [],
  spawnCalls: [],
  spawnResult: { stderr: '', stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFindingsMocks')]
export function getScriptArgs() {
  return [...state.args]
}
export function getScriptLogger() {
  return {
    log(message) {
      state.logs.push({ level: 'log', message: String(message) })
    },
    success(message) {
      state.logs.push({ level: 'success', message: String(message) })
    },
  }
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFindingsMocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnResult
}
`)

const PATHS_MOCK_URL = inlineModule(`
export const REPO_ROOT = '/mock/repo/root'
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintFindingsMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
  return Promise.resolve()
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { countFindingsByRule, findingsForRule, main, SCRIPT_META } =
  await import('../../../../.vowen/scripts/lint/findings.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.args = []
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnResult = { stderr: '', stdout: '' }
}

test('countFindingsByRule counts plugin-qualified diagnostics and ignores file paths', () => {
  const sample = [
    '  x vowen(no-foo): bad foo',
    '    ,-[.config/oxlint-plugin/vowen/other-rule/index.mts:12:3]',
    '  × vowen(no-foo): another foo',
    '  x typescript-eslint(no-explicit-any): avoid any',
    '  × eslint(no-console): no console',
  ].join('\r\n')

  const counts = countFindingsByRule(sample)
  assert.equal(counts.get('vowen(no-foo)'), 2)
  assert.equal(counts.get('typescript-eslint(no-explicit-any)'), 1)
  assert.equal(counts.get('eslint(no-console)'), 1)
  assert.equal(counts.has('vowen(other-rule)'), false)
})

test('findingsForRule matches full plugin(rule) or bare rule name', () => {
  const counts = new Map<string, number>([
    ['vowen(no-dup)', 2],
    ['other(no-dup)', 3],
    ['eslint(eqeqeq)', 1],
  ])

  assert.equal(findingsForRule(counts, 'vowen(no-dup)'), 2)
  assert.equal(findingsForRule(counts, 'no-dup'), 5)
  assert.equal(findingsForRule(counts, 'eqeqeq'), 1)
  assert.equal(findingsForRule(counts, 'missing-rule'), 0)
})

test('findings main handles entrypoint registration, no findings, --rule, and sorted summary', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.meta, SCRIPT_META)

  resetMocks()
  mockState.spawnResult = { stderr: null, stdout: null }
  await mockState.runMainCalls[0]!.fn()
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: ['.vowen/scripts/lint.mts', '--all'],
      command: process.execPath,
      options: { cwd: '/mock/repo/root', encoding: 'utf8' },
    },
  ])
  assert.deepEqual(mockState.logs, [
    { level: 'success', message: '[lint-findings] no findings.' },
  ])

  resetMocks()
  mockState.args = ['--rule', 'no-foo', '--', 'src/index.mts']
  mockState.spawnResult = {
    stderr: '  x vowen(no-foo): stderr hit\n',
    stdout: '  x vowen(no-foo): stdout hit\n  x eslint(no-var): ignore\n',
  }
  await main()
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '.vowen/scripts/lint.mts',
    'src/index.mts',
  ])
  assert.deepEqual(mockState.logs, [{ level: 'log', message: 'no-foo: 2' }])

  resetMocks()
  mockState.spawnResult = {
    stderr: '',
    stdout: [
      '  x vowen(zeta): 1',
      '  x vowen(alpha): 1',
      '  x vowen(beta): 1',
      '  x vowen(beta): 2',
    ].join('\n'),
  }
  await main()
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: '     2  vowen(beta)' },
    { level: 'log', message: '     1  vowen(alpha)' },
    { level: 'log', message: '     1  vowen(zeta)' },
  ])
})
