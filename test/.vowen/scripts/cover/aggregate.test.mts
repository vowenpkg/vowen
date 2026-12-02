import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface AggregateMockState {
  aggregateCalls: number[]
  aggregateExitCode: number
  aggregateShouldThrow: boolean
  assertDepsCalls: string[]
  collectCalls: Array<{ index: number; count: number }>
  deleteCalls: Array<{ target: string; options: { base?: string } }>
  parseCalls: string[][]
  parseResult: number
  registerActiveRunCalls: number
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; heavyJob: string; help: string; json: string }
  }>
  scriptArgs: string[]
  unregisterActiveRunCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.coverAggregateMocks')
const mockState: AggregateMockState = {
  aggregateCalls: [],
  aggregateExitCode: 0,
  aggregateShouldThrow: false,
  assertDepsCalls: [],
  collectCalls: [],
  deleteCalls: [],
  parseCalls: [],
  parseResult: 2,
  registerActiveRunCalls: 0,
  runMainCalls: [],
  scriptArgs: ['--shards=2'],
  unregisterActiveRunCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REPO_ROOT_FIXTURE = '/tmp/vowen-cover-aggregate-root'
const SCRATCH_DIR_FIXTURE = '/tmp/vowen-cover-aggregate-scratch/run-1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:agg-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:agg-scratch-isolation') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export {}`,
      }
    }
    if (url === 'mock:agg-shard-gate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function parseCoverageAggregateArgs(args) {
            state.parseCalls.push(args)
            return state.parseResult
          }
          export async function aggregateCoverageShards(count) {
            state.aggregateCalls.push(count)
            if (state.aggregateShouldThrow) {
              throw new Error('aggregate failed')
            }
            return state.aggregateExitCode
          }
        `,
      }
    }
    if (url === 'mock:agg-shard-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export async function collectCoverageShard(opts) {
            state.collectCalls.push(opts)
          }
        `,
      }
    }
    if (url === 'mock:agg-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:agg-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:agg-active-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function registerActiveRun() {
            state.registerActiveRunCalls += 1
          }
          export function unregisterActiveRun() {
            state.unregisterActiveRunCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:agg-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(REPO_ROOT_FIXTURE)}
          export const COVERAGE_SCRATCH_DIR = ${JSON.stringify(SCRATCH_DIR_FIXTURE)}
        `,
      }
    }
    if (url === 'mock:agg-strict') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function strictDeleteSync(target, options) {
            state.deleteCalls.push({ target, options })
          }
        `,
      }
    }
    if (url === 'mock:agg-workspace-install') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverAggregateMocks')]
          export function assertWorkspaceDependenciesInstalled(root) {
            state.assertDepsCalls.push(root)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/aggregate.mts')) {
      const map: Record<string, string> = {
        '../process/script-output.mts': 'mock:agg-script-output',
        './scratch-isolation.mts': 'mock:agg-scratch-isolation',
        './shard/gate.mts': 'mock:agg-shard-gate',
        './shard/run.mts': 'mock:agg-shard-run',
        '../process/is-main-module.mts': 'mock:agg-is-main',
        '../process/main/run.mts': 'mock:agg-run-main',
        '../process/active-run-marker.mts': 'mock:agg-active-run',
        '../paths.mts': 'mock:agg-paths',
        '../fs/strict.mts': 'mock:agg-strict',
        '../lib/workspace-installation.mts': 'mock:agg-workspace-install',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/cover/aggregate.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  mockState.aggregateCalls.length = 0
  mockState.aggregateExitCode = 0
  mockState.aggregateShouldThrow = false
  mockState.assertDepsCalls.length = 0
  mockState.collectCalls.length = 0
  mockState.deleteCalls.length = 0
  mockState.parseCalls.length = 0
  mockState.parseResult = 2
  mockState.registerActiveRunCalls = 0
  mockState.scriptArgs = ['--shards=2']
  mockState.unregisterActiveRunCalls = 0
}

test('main aggregates shards without collecting when --shards is passed', async t => {
  resetMocks(t)
  mockState.scriptArgs = ['--shards=4']
  mockState.parseResult = 4
  mockState.aggregateExitCode = 0

  await main()

  assert.deepEqual(mockState.parseCalls, [['--shards=4']])
  assert.deepEqual(mockState.collectCalls, [])
  assert.deepEqual(mockState.aggregateCalls, [4])
  assert.equal(process.exitCode, 0)

  mockState.scriptArgs = []
  await main()
  assert.deepEqual(mockState.parseCalls, [['--shards=4'], []])
})

test('main collects each shard before aggregating when --collect=<count> is the sole arg', async t => {
  resetMocks(t)
  mockState.scriptArgs = ['--collect=3']
  mockState.parseResult = 3
  mockState.aggregateExitCode = 2

  await main()

  assert.deepEqual(mockState.parseCalls, [['--shards=3']])
  assert.deepEqual(mockState.collectCalls, [
    { index: 1, count: 3 },
    { index: 2, count: 3 },
    { index: 3, count: 3 },
  ])
  assert.deepEqual(mockState.aggregateCalls, [3])
  assert.equal(process.exitCode, 2)
})

test('isMainModule runner cleans scratch dir only when run completes with exitCode 0', async t => {
  resetMocks(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.heavyJob, 'coverage')
  assert.equal(entry.meta.json, 'result')

  mockState.scriptArgs = ['--shards=2']
  mockState.parseResult = 2
  mockState.aggregateExitCode = 0
  await entry.fn()

  assert.deepEqual(mockState.assertDepsCalls, [REPO_ROOT_FIXTURE])
  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.deepEqual(mockState.deleteCalls, [
    {
      target: SCRATCH_DIR_FIXTURE,
      options: { base: path.dirname(SCRATCH_DIR_FIXTURE) },
    },
  ])
})

test('isMainModule runner preserves scratch dir when exitCode is non-zero', async t => {
  resetMocks(t)
  const entry = mockState.runMainCalls[0]!
  mockState.aggregateExitCode = 1

  await entry.fn()

  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.deepEqual(mockState.deleteCalls, [])
})

test('isMainModule runner unregisters active run and skips scratch delete on error', async t => {
  resetMocks(t)
  const entry = mockState.runMainCalls[0]!
  process.exitCode = undefined
  mockState.aggregateShouldThrow = true

  await assert.rejects(() => entry.fn(), { message: 'aggregate failed' })

  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.deepEqual(mockState.deleteCalls, [])
})
