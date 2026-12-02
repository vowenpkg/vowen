import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface ShardMockState {
  assertDepsCalls: string[]
  collectCalls: unknown[]
  collectReceipt: string
  collectShouldThrow: boolean
  deleteCalls: Array<{ target: string; options: unknown }>
  logMessages: string[]
  parseCalls: string[][]
  parseResult: { index: number; count: number; forceFresh: boolean }
  registerActiveRunCalls: number
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; heavyJob: string; help: string; json: string }
  }>
  scriptArgs: string[]
  unregisterActiveRunCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.coverShardMocks')
const mockState: ShardMockState = {
  assertDepsCalls: [],
  collectCalls: [],
  collectReceipt: '.cache/vowen/coverage-shards/1/receipt.json',
  collectShouldThrow: false,
  deleteCalls: [],
  logMessages: [],
  parseCalls: [],
  parseResult: { index: 1, count: 2, forceFresh: false },
  registerActiveRunCalls: 0,
  runMainCalls: [],
  scriptArgs: ['--shard=1/2'],
  unregisterActiveRunCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REPO_ROOT_FIXTURE = '/tmp/vowen-cover-shard-root'
const SCRATCH_DIR_FIXTURE = '/tmp/vowen-cover-shard-scratch/run-1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:shard-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              log(msg) { state.logMessages.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:shard-scratch-isolation') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export {}',
      }
    }
    if (url === 'mock:shard-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function parseCoverageShardArgs(args) {
            state.parseCalls.push(args)
            return state.parseResult
          }
          export async function collectCoverageShard(opts) {
            state.collectCalls.push(opts)
            if (state.collectShouldThrow) {
              throw new Error('collect failed')
            }
            return state.collectReceipt
          }
        `,
      }
    }
    if (url === 'mock:shard-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:shard-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:shard-active-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function registerActiveRun() {
            state.registerActiveRunCalls += 1
          }
          export function unregisterActiveRun() {
            state.unregisterActiveRunCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:shard-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(REPO_ROOT_FIXTURE)}
          export const COVERAGE_SCRATCH_DIR = ${JSON.stringify(SCRATCH_DIR_FIXTURE)}
        `,
      }
    }
    if (url === 'mock:shard-strict') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function strictDeleteSync(target, options) {
            state.deleteCalls.push({ target, options })
          }
        `,
      }
    }
    if (url === 'mock:shard-workspace-install') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardMocks')]
          export function assertWorkspaceDependenciesInstalled(root) {
            state.assertDepsCalls.push(root)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/shard.mts')) {
      const map: Record<string, string> = {
        '../process/script-output.mts': 'mock:shard-script-output',
        './scratch-isolation.mts': 'mock:shard-scratch-isolation',
        './shard/run.mts': 'mock:shard-run',
        '../process/is-main-module.mts': 'mock:shard-is-main',
        '../process/main/run.mts': 'mock:shard-run-main',
        '../process/active-run-marker.mts': 'mock:shard-active-run',
        '../paths.mts': 'mock:shard-paths',
        '../fs/strict.mts': 'mock:shard-strict',
        '../lib/workspace-installation.mts': 'mock:shard-workspace-install',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/cover/shard.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  mockState.assertDepsCalls.length = 0
  mockState.collectCalls.length = 0
  mockState.collectShouldThrow = false
  mockState.deleteCalls.length = 0
  mockState.logMessages.length = 0
  mockState.parseCalls.length = 0
  mockState.parseResult = { index: 1, count: 2, forceFresh: false }
  mockState.registerActiveRunCalls = 0
  mockState.scriptArgs = ['--shard=1/2']
  mockState.unregisterActiveRunCalls = 0
}

test('main collects coverage shard and logs saved receipt', async t => {
  resetMocks(t)
  await main()

  assert.deepEqual(mockState.parseCalls, [['--shard=1/2']])
  assert.deepEqual(mockState.collectCalls, [
    { index: 1, count: 2, forceFresh: false },
  ])
  assert.deepEqual(mockState.logMessages, [
    'Coverage shard evidence saved: .cache/vowen/coverage-shards/1/receipt.json. Global coverage requires cover:aggregate.',
  ])
})

test('isMainModule runner skips scratch cleanup when exitCode is non-zero or main throws', async t => {
  resetMocks(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.heavyJob, 'coverage')
  assert.equal(entry.meta.json, 'result')

  process.exitCode = 1
  await entry.fn()
  assert.deepEqual(mockState.assertDepsCalls, [REPO_ROOT_FIXTURE])
  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.deepEqual(mockState.deleteCalls, [])

  process.exitCode = 0
  mockState.collectShouldThrow = true
  await assert.rejects(() => entry.fn(), { message: 'collect failed' })
  assert.equal(mockState.registerActiveRunCalls, 2)
  assert.equal(mockState.unregisterActiveRunCalls, 2)
  assert.deepEqual(mockState.deleteCalls, [])
})

test('isMainModule runner attempts scratch cleanup when completed with exitCode 0', async t => {
  resetMocks(t)
  const entry = mockState.runMainCalls[0]!
  process.exitCode = undefined

  await assert.rejects(() => entry.fn(), ReferenceError)
  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
})
