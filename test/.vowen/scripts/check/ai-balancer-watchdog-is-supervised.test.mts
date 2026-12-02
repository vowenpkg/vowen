import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  failMessages: string[]
  proxySupervised: boolean
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  watchdogSupervised: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.aiBalancerWatchdogIsSupervisedMocks')
const mockState: MockState = {
  debugCalls: [],
  failMessages: [],
  proxySupervised: true,
  runMainCalls: [],
  watchdogSupervised: true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:abwis-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:abwis-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerWatchdogIsSupervisedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:abwis-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerWatchdogIsSupervisedMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:abwis-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerWatchdogIsSupervisedMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ args, ns })
          }
        `,
      }
    }
    if (url === 'mock:abwis-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerWatchdogIsSupervisedMocks')]
          export function serviceIsInstalled() {
            return state.proxySupervised
          }
          export function watchdogIsInstalled() {
            return state.watchdogSupervised
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/ai-balancer-watchdog-is-supervised.mts')
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:abwis-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:abwis-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:abwis-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:abwis-debug' }
      }
      if (specifier === '../ai/balancer/service.mts') {
        return { shortCircuit: true, url: 'mock:abwis-service' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { judgeWatchdog, main } =
  await import('../../../../.vowen/scripts/check/ai-balancer-watchdog-is-supervised.mts')
hooks.deregister()

describe('ai-balancer-watchdog-is-supervised', () => {
  const originalArgv = [...process.argv]

  afterEach(() => {
    process.argv = [...originalArgv]
    mockState.debugCalls = []
    mockState.failMessages = []
    mockState.proxySupervised = true
    mockState.watchdogSupervised = true
  })

  it('registers entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)
    assert.equal(await entry.fn(), 0)
  })

  it('judgeWatchdog requires watchdog only when proxy is supervised', () => {
    assert.deepEqual(
      judgeWatchdog({ proxySupervised: false, watchdogSupervised: false }),
      { message: 'the balancer watchdog is supervised', ok: true },
    )
    assert.deepEqual(
      judgeWatchdog({ proxySupervised: false, watchdogSupervised: true }),
      { message: 'the balancer watchdog is supervised', ok: true },
    )
    assert.deepEqual(
      judgeWatchdog({ proxySupervised: true, watchdogSupervised: true }),
      { message: 'the balancer watchdog is supervised', ok: true },
    )

    const missing = judgeWatchdog({
      proxySupervised: true,
      watchdogSupervised: false,
    })
    assert.equal(missing.ok, false)
    assert.match(
      missing.message,
      /the proxy is supervised but the watchdog is not/,
    )
  })

  it('main returns 0 and emits debugNs when ok and not quiet', async () => {
    process.argv = ['node', 'script.mts']
    mockState.proxySupervised = true
    mockState.watchdogSupervised = true

    const code = await main()
    assert.equal(code, 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
  })

  it('main suppresses debugNs when --quiet is passed', async () => {
    process.argv = ['node', 'script.mts', '--quiet']
    mockState.proxySupervised = false
    mockState.watchdogSupervised = false

    const code = await main()
    assert.equal(code, 0)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.failMessages.length, 0)
  })

  it('main logs failure and returns 1 when proxy is supervised without watchdog', async () => {
    process.argv = ['node', 'script.mts']
    mockState.proxySupervised = true
    mockState.watchdogSupervised = false

    const code = await main()
    assert.equal(code, 1)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(
      mockState.failMessages[0]!,
      /^\[check-ai-balancer-watchdog-is-supervised\] the proxy is supervised/,
    )
  })
})
