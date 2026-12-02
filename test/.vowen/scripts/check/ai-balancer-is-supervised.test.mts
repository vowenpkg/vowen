import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  failMessages: string[]
  installed: boolean
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  served: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')
const mockState: MockState = {
  debugCalls: [],
  failMessages: [],
  installed: true,
  runMainCalls: [],
  served: true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:abis-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:abis-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:abis-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')]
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
    if (url === 'mock:abis-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ args, ns })
          }
        `,
      }
    }
    if (url === 'mock:abis-probe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')]
          export async function probeServes() {
            return { served: state.served }
          }
        `,
      }
    }
    if (url === 'mock:abis-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerIsSupervisedMocks')]
          export function serviceIsInstalled() {
            return state.installed
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/ai-balancer-is-supervised.mts')) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:abis-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:abis-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:abis-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:abis-debug' }
      }
      if (specifier === '../ai/balancer/probe.mts') {
        return { shortCircuit: true, url: 'mock:abis-probe' }
      }
      if (specifier === '../ai/balancer/service.mts') {
        return { shortCircuit: true, url: 'mock:abis-service' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { judgeSupervision, main } =
  await import('../../../../.vowen/scripts/check/ai-balancer-is-supervised.mts')
hooks.deregister()

describe('ai-balancer-is-supervised', () => {
  const originalArgv = [...process.argv]

  afterEach(() => {
    process.argv = [...originalArgv]
    mockState.debugCalls = []
    mockState.failMessages = []
    mockState.installed = true
    mockState.served = true
  })

  it('registers entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)
    assert.equal(await entry.fn(), 0)
  })

  it('judgeSupervision evaluates installed and served independently', () => {
    assert.deepEqual(judgeSupervision({ installed: true, served: true }), [
      { message: 'a supervisor owns the balancer proxy', ok: true },
      { message: 'the proxy served a request', ok: true },
    ])

    const bothBad = judgeSupervision({ installed: false, served: false })
    assert.equal(bothBad.length, 2)
    assert.equal(bothBad[0]!.ok, false)
    assert.match(bothBad[0]!.message, /no supervisor owns the balancer proxy/)
    assert.equal(bothBad[1]!.ok, false)
    assert.match(bothBad[1]!.message, /the proxy served no request/)

    const onlyUnserved = judgeSupervision({ installed: true, served: false })
    assert.equal(onlyUnserved[0]!.ok, true)
    assert.equal(onlyUnserved[1]!.ok, false)
  })

  it('main returns 0 and logs debugNs when supervised and serving without --quiet', async () => {
    process.argv = ['node', 'script.mts']
    mockState.installed = true
    mockState.served = true

    const code = await main()
    assert.equal(code, 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
  })

  it('main suppresses debugNs when --quiet is passed', async () => {
    process.argv = ['node', 'script.mts', '--quiet']
    mockState.installed = true
    mockState.served = true

    const code = await main()
    assert.equal(code, 0)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.failMessages.length, 0)
  })

  it('main logs failures and returns 1 when unsupervised or not serving', async () => {
    process.argv = ['node', 'script.mts']
    mockState.installed = false
    mockState.served = false

    const code = await main()
    assert.equal(code, 1)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.failMessages.length, 2)
    assert.match(
      mockState.failMessages[0]!,
      /^\[check-ai-balancer-is-supervised\] no supervisor owns/,
    )
    assert.match(
      mockState.failMessages[1]!,
      /^\[check-ai-balancer-is-supervised\] the proxy served no request/,
    )
  })
})
