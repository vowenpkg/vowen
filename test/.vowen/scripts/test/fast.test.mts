import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { RunTestLaneOptions } from '../../../../.vowen/scripts/test/lane-entrypoint.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  isMain: boolean
  laneCalls: Array<{
    lane: string
    options: RunTestLaneOptions | undefined
  }>
  laneResult: number
  runMainCalls: Array<{
    meta: ScriptMeta | undefined
    result: number | undefined | void
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.fastMocks')
const mockState: MockState = {
  isMain: true,
  laneCalls: [],
  laneResult: 7,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const FAST_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/test/fast.mts'),
).href
const MOCK_IS_MAIN_URL = 'mock:fast-is-main?test=1'
const MOCK_RUN_MAIN_URL = 'mock:fast-run-main?test=1'
const MOCK_LANE_URL = 'mock:fast-lane-entrypoint?test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_IS_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fastMocks')]
          export function isMainModule() {
            return state.isMain
          }
        `,
      }
    }
    if (url === MOCK_RUN_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fastMocks')]
          export function runMain(fn, meta) {
            const result = fn()
            state.runMainCalls.push({ meta, result })
          }
        `,
      }
    }
    if (url === MOCK_LANE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fastMocks')]
          export function runTestLane(lane, options) {
            state.laneCalls.push({ lane, options })
            if (options?.execute) {
              return options.execute('node', [...(options.args ?? [])]) ?? 1
            }
            return state.laneResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(FAST_URL)) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: MOCK_IS_MAIN_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MOCK_RUN_MAIN_URL }
      }
      if (specifier === './lane-entrypoint.mts') {
        return { shortCircuit: true, url: MOCK_LANE_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/test/fast.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('fast entrypoint runs main with SCRIPT_META when invoked as main module', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.deepEqual(mockState.runMainCalls[0], {
    meta: {
      describe: 'run the fast test lane',
      help: 'Usage: pnpm run test:fast',
      json: 'result',
    },
    result: 7,
  })
  assert.deepEqual(mockState.laneCalls[0], {
    lane: 'fast',
    options: undefined,
  })
})

test('fast main delegates to runTestLane with fast lane and options', () => {
  mockState.laneCalls.length = 0
  const options: RunTestLaneOptions = {
    args: ['--bail'],
    execute: () => 3,
  }
  const code = main(options)
  assert.equal(code, 3)
  assert.deepEqual(mockState.laneCalls, [{ lane: 'fast', options }])
})
