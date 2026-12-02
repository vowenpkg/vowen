import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BalancerLiveness } from '../../../../../.vowen/scripts/balancer/liveness.mts'

interface WatchdogMockState {
  observeBalancerReadiness?:
    | (() => Promise<BalancerLiveness | 'refreshing'>)
    | undefined
  ensureBalancerHealthy?:
    | ((options?: { revive?: () => boolean }) => Promise<boolean>)
    | undefined
  reviveViaService?: (() => boolean) | undefined
  warns: string[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: unknown
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.balancerWatchdogMocks')
const mockState: WatchdogMockState = {
  warns: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const WATCHDOG_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/watchdog.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === WATCHDOG_URL) {
      const mapping: Record<string, string> = {
        '../../process/script-output.mts': 'mock:watchdog-script-output',
        './liveness.mts': 'mock:watchdog-liveness',
        './probe.mts': 'mock:watchdog-probe',
        './service/index.mts': 'mock:watchdog-service',
        '../../process/is-main-module.mts': 'mock:watchdog-is-main',
        '../../process/main/run.mts': 'mock:watchdog-run-main',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:watchdog-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerWatchdogMocks')]
          export function getScriptLogger() {
            return {
              warn(message) {
                state.warns.push(String(message))
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:watchdog-liveness') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerWatchdogMocks')]
          export async function observeBalancerReadiness() {
            if (state.observeBalancerReadiness) {
              return state.observeBalancerReadiness()
            }
            return 'serving'
          }
        `,
      }
    }
    if (url === 'mock:watchdog-probe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerWatchdogMocks')]
          export async function ensureBalancerHealthy(options) {
            if (state.ensureBalancerHealthy) {
              return state.ensureBalancerHealthy(options)
            }
            return true
          }
        `,
      }
    }
    if (url === 'mock:watchdog-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerWatchdogMocks')]
          export function reviveViaService() {
            if (state.reviveViaService) {
              return state.reviveViaService()
            }
            return false
          }
        `,
      }
    }
    if (url === 'mock:watchdog-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:watchdog-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerWatchdogMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, runWatchdogLoop, WATCHDOG_INTERVAL_SECONDS, watchdogTick } =
  await import('../../../../../.vowen/scripts/ai/balancer/watchdog.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetWatchdogMocks(t: test.TestContext): void {
  mockState.observeBalancerReadiness = undefined
  mockState.ensureBalancerHealthy = undefined
  mockState.reviveViaService = undefined
  mockState.warns = []
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('watchdogTick returns true without recovery for refreshing or serving, and recovers otherwise', async t => {
  resetWatchdogMocks(t)
  assert.equal(WATCHDOG_INTERVAL_SECONDS, 30)

  let recoveryCalls = 0
  mockState.ensureBalancerHealthy = async options => {
    recoveryCalls += 1
    assert.equal(options?.revive?.(), true)
    return false
  }
  mockState.reviveViaService = () => true

  mockState.observeBalancerReadiness = async () => 'refreshing'
  assert.equal(await watchdogTick(), true)
  assert.equal(recoveryCalls, 0)

  mockState.observeBalancerReadiness = async () => 'serving'
  assert.equal(await watchdogTick(), true)
  assert.equal(recoveryCalls, 0)

  mockState.observeBalancerReadiness = async () => 'stalled'
  assert.equal(await watchdogTick(), false)
  assert.equal(recoveryCalls, 1)

  mockState.ensureBalancerHealthy = async () => true
  mockState.observeBalancerReadiness = async () => 'down'
  assert.equal(await watchdogTick(), true)
})

test('runWatchdogLoop logs warnings on unhealthy ticks, absorbs thrown ticks, and sleeps', async t => {
  resetWatchdogMocks(t)

  const sleepMs: number[] = []
  let tick = 0
  mockState.observeBalancerReadiness = async () => {
    tick += 1
    if (tick === 1) {
      return 'serving'
    }
    if (tick === 2) {
      return 'down'
    }
    throw new Error('transient probe failure')
  }
  mockState.ensureBalancerHealthy = async () => false

  const stopLoop = new Error('stop-watchdog-loop')
  mock.method(globalThis, 'setTimeout', ((fn: () => void, ms?: number) => {
    sleepMs.push(ms ?? 0)
    if (sleepMs.length >= 3) {
      throw stopLoop
    }
    queueMicrotask(fn)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout)

  await assert.rejects(() => runWatchdogLoop({ intervalSeconds: 5 }), {
    message: 'stop-watchdog-loop',
  })

  assert.deepEqual(sleepMs, [5000, 5000, 5000])
  assert.deepEqual(mockState.warns, [
    'ai-balancer-watchdog: proxy did not answer; retired and revived it.',
  ])
})

test('main handles --once (healthy and unhealthy), loop invocation, and entrypoint registration', async t => {
  resetWatchdogMocks(t)
  assert.equal(mockState.runMainCalls.length, 1)

  process.argv = ['node', 'watchdog.mts', '--once']
  process.exitCode = undefined
  mockState.observeBalancerReadiness = async () => 'serving'
  await mockState.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)

  mockState.observeBalancerReadiness = async () => 'down'
  mockState.ensureBalancerHealthy = async () => false
  await main()
  assert.equal(process.exitCode, 1)

  // Default loop mode (without --once) uses WATCHDOG_INTERVAL_SECONDS
  process.argv = ['node', 'watchdog.mts']
  mockState.observeBalancerReadiness = async () => 'serving'
  const sleepMs: number[] = []
  mock.method(globalThis, 'setTimeout', ((_fn: () => void, ms?: number) => {
    sleepMs.push(ms ?? 0)
    throw new Error('stop-default-loop')
  }) as typeof setTimeout)
  await assert.rejects(() => main(), { message: 'stop-default-loop' })
  assert.deepEqual(sleepMs, [WATCHDOG_INTERVAL_SECONDS * 1000])
})
