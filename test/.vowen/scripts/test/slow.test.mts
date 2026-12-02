import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { after, describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { RunTestLaneOptions } from '../../../../.vowen/scripts/test/lane-entrypoint.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type * as SlowModule from '../../../../.vowen/scripts/test/slow.mts'

interface SlowMockState {
  isMainModule: boolean
  laneCalls: Array<{
    lane: string
    options: RunTestLaneOptions | undefined
  }>
  laneResult: number
  runMainCalls: Array<{
    fn: () => number
    meta: ScriptMeta | undefined
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/test/slow.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.slowMocks')

const state: SlowMockState = {
  isMainModule: true,
  laneCalls: [],
  laneResult: 0,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.slowMocks')]
export function isMainModule() {
  return state.isMainModule
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.slowMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const LANE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.slowMocks')]
export function runTestLane(lane, options) {
  state.laneCalls.push({ lane, options })
  return state.laneResult
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL.startsWith(SCRIPT_URL)) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
      if (specifier === './lane-entrypoint.mts') {
        return { shortCircuit: true, url: LANE_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const slowModule = (await import(SCRIPT_URL)) as typeof SlowModule

describe('slow test lane entrypoint', () => {
  test('registers runMain when loaded as main module and delegates to slow lane', () => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.deepEqual(entry.meta, {
      describe: 'run the slow test lane',
      help: 'Usage: pnpm run test:slow',
      json: 'result',
    })

    state.laneCalls.length = 0
    state.laneResult = 7
    assert.equal(entry.fn(), 7)
    assert.deepEqual(state.laneCalls, [{ lane: 'slow', options: undefined }])
  })

  test('main forwards RunTestLaneOptions to runTestLane', () => {
    state.laneCalls.length = 0
    state.laneResult = 2
    const execute = (): number => 0
    const options: RunTestLaneOptions = {
      args: ['--filter', 'foo'],
      execute,
    }
    assert.equal(slowModule.main(options), 2)
    assert.deepEqual(state.laneCalls, [{ lane: 'slow', options }])
  })

  test('does not register runMain when not loaded as main module', () => {
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { main } from ${JSON.stringify(SCRIPT_URL)}; console.log(typeof main);`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(child.status, 0)
    assert.equal(child.stdout.trim(), 'function')
  })
})
