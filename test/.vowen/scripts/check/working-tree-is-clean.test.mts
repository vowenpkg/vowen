import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnSyncResult {
  status: number
  stdout?: string | undefined
}

interface MockState {
  ci: boolean
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  infos: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: Array<{
    args: readonly string[]
    cmd: string
    options: Record<string, unknown>
  }>
  spawnResult: SpawnSyncResult
}

const MOCK_KEY = Symbol.for('vowen.working-tree-is-clean.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/working-tree-is-clean.mts'),
).href

const mockState: MockState = {
  ci: false,
  debugCalls: [],
  errors: [],
  fails: [],
  infos: [],
  repoRoot: '/virtual/repo',
  runMainCalls: [],
  spawnCalls: [],
  spawnResult: { status: 0, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wtc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:wtc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')]
          export function getScriptLogger() {
            return {
              error(msg) { state.errors.push(String(msg)) },
              fail(msg) { state.fails.push(String(msg)) },
              info(msg) { state.infos.push(String(msg)) },
            }
          }
        `,
      }
    }
    if (url === 'mock:wtc-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')]
          export function spawnSync(cmd, args, options) {
            state.spawnCalls.push({ cmd, args, options })
            return state.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:wtc-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')]
          export function isCI() { return state.ci }
        `,
      }
    }
    if (url === 'mock:wtc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:wtc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wtc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.working-tree-is-clean.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wtc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wtc-logger' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:wtc-spawn' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:wtc-utils' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:wtc-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wtc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wtc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { cleanTreeIsExpected, main, workingTreeChanges } =
  await import('../../../../.vowen/scripts/check/working-tree-is-clean.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.ci = false
  mockState.debugCalls.length = 0
  mockState.errors.length = 0
  mockState.fails.length = 0
  mockState.infos.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnResult = { status: 0, stdout: '' }
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('working-tree-is-clean', () => {
  it('registers CLI entrypoint via runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    process.argv = ['node', 'working-tree-is-clean.mts', '--quiet']
    mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.infos.length, 0)
  })

  it('cleanTreeIsExpected returns true in CI or with --release and false otherwise', () => {
    process.argv = ['node', 'working-tree-is-clean.mts']
    mockState.ci = false
    assert.equal(cleanTreeIsExpected(), false)

    mockState.ci = true
    assert.equal(cleanTreeIsExpected(), true)

    mockState.ci = false
    process.argv = ['node', 'working-tree-is-clean.mts', '--release']
    assert.equal(cleanTreeIsExpected(), true)
  })

  it('workingTreeChanges parses clean, undefined, and dirty porcelain outputs', () => {
    mockState.spawnResult = { status: 0, stdout: undefined }
    assert.deepEqual(workingTreeChanges(), [])

    mockState.spawnResult = { status: 0, stdout: '   \n' }
    assert.deepEqual(workingTreeChanges(), [])

    mockState.spawnResult = {
      status: 0,
      stdout: ' M src/a.ts\r\n?? src/b.ts\n',
    }
    assert.deepEqual(workingTreeChanges(), ['M src/a.ts', '?? src/b.ts'])
    assert.deepEqual(mockState.spawnCalls.at(-1), {
      args: ['status', '--porcelain'],
      cmd: 'git',
      options: { cwd: '/virtual/repo', encoding: 'utf8' },
    })
  })

  it('main skips with info message unless --quiet when clean tree is not expected', () => {
    mockState.ci = false
    process.argv = ['node', 'working-tree-is-clean.mts']
    main()
    assert.equal(mockState.infos.length, 1)
    assert.match(mockState.infos[0]!, /skipped/)

    mockState.infos.length = 0
    process.argv = ['node', 'working-tree-is-clean.mts', '--quiet']
    main()
    assert.equal(mockState.infos.length, 0)
  })

  it('main reports uncommitted changes and sets exitCode 1 when dirty', () => {
    mockState.ci = true
    process.argv = ['node', 'working-tree-is-clean.mts']
    mockState.spawnResult = {
      status: 0,
      stdout: 'M  file-one.mts\n?? file-two.mts\n',
    }
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /uncommitted changes/)
    assert.equal(mockState.errors.length, 4)
    assert.match(mockState.errors[0]!, /M  file-one\.mts/)
    assert.match(mockState.errors[1]!, /\?\? file-two\.mts/)
  })

  it('main logs debug message when clean unless --quiet', () => {
    mockState.ci = true
    mockState.spawnResult = { status: 0, stdout: '' }

    process.argv = ['node', 'working-tree-is-clean.mts']
    main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    mockState.debugCalls.length = 0
    process.argv = ['node', 'working-tree-is-clean.mts', '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)
  })
})
