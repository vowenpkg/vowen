import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface MockState {
  configured: {
    effective: string
    purpose: string
    verdict: { reason: string }
    wireModel: string
  }
  errors: string[]
  freeRung: boolean
  infos: string[]
  isMain: boolean
  primaryProvider: string
  proxySource: string | undefined
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.test.balancerPrimaryRungIsPaid')

const state: MockState = {
  configured: {
    effective: 'fireworks-ai',
    purpose: 'general',
    verdict: { reason: 'paid seat admitted' },
    wireModel: 'accounts/fireworks/models/qwen3p7-plus',
  },
  errors: [],
  freeRung: false,
  infos: [],
  isMain: false,
  primaryProvider: 'fireworks-ai',
  proxySource: `import { primaryRungVerdict } from './rung-policy.mts'\nprimaryRungVerdict()\n`,
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/balancer-primary-rung-is-paid.mts',
      )
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-run-main' }
      }
      if (specifier === '../ai/balancer/active-rung.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-active-rung' }
      }
      if (specifier === '../ai/balancer/rung-policy.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-rung-policy' }
      }
      if (specifier === '../ai/balancer/transport.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-transport' }
      }
      if (specifier === './balancer-routing-is-context-aware.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paid-read-proxy' }
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock:balancer-paid-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')]
          export function getScriptLogger() {
            return {
              info: msg => s.infos.push(msg),
              log: msg => s.infos.push(msg),
              warn: msg => s.errors.push(msg),
              error: msg => s.errors.push(msg),
              fail: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:balancer-paid-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].isMain
          }
        `,
      }
    }
    if (url === 'mock:balancer-paid-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:balancer-paid-active-rung') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function configuredRung() {
            return globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].configured
          }
        `,
      }
    }
    if (url === 'mock:balancer-paid-rung-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isFreeRung() {
            return globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].freeRung
          }
        `,
      }
    }
    if (url === 'mock:balancer-paid-transport') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const PRIMARY_PROVIDER = globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].primaryProvider
        `,
      }
    }
    if (url === 'mock:balancer-paid-read-proxy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function readProxySource() {
            return globalThis[Symbol.for('vowen.test.balancerPrimaryRungIsPaid')].proxySource
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

state.isMain = true
const mod =
  await import('../../../../.vowen/scripts/check/balancer-primary-rung-is-paid.mts')
const {
  balancerPrimaryRungIsPaid,
  checkPrimaryIsPaid,
  checkVerdictIsCalled,
  checkVerdictIsImported,
  main,
} = mod

test('checkVerdictIsImported and checkVerdictIsCalled validate proxy wiring', () => {
  const wired = `import { primaryRungVerdict } from './rung-policy.mts'\nprimaryRungVerdict(arg)\n`
  assert.equal(checkVerdictIsImported(wired).passed, true)
  assert.equal(checkVerdictIsCalled(wired).passed, true)

  const deadImport = `import { primaryRungVerdict } from './rung-policy.mts'\nconst x = 1\n`
  assert.equal(checkVerdictIsImported(deadImport).passed, true)
  assert.equal(checkVerdictIsCalled(deadImport).passed, false)

  const unwired = `export const ok = true\n`
  assert.equal(checkVerdictIsImported(unwired).passed, false)
  assert.equal(checkVerdictIsCalled(unwired).passed, false)
})

test('checkPrimaryIsPaid reports paid vs free configured primary rungs', () => {
  state.freeRung = false
  state.configured = {
    effective: 'fireworks-ai',
    purpose: 'general',
    verdict: { reason: 'paid seat' },
    wireModel: 'model-paid',
  }
  const paidResult = checkPrimaryIsPaid()
  assert.equal(paidResult.passed, true)
  assert.match(
    paidResult.message,
    /fireworks-ai serving model-paid is a paid seat/,
  )

  state.freeRung = true
  state.configured = {
    effective: 'anthropic',
    purpose: 'general',
    verdict: { reason: 'free tier blocked' },
    wireModel: 'model-free',
  }
  const freeResult = checkPrimaryIsPaid()
  assert.equal(freeResult.passed, false)
  assert.match(freeResult.message, /which is a FREE seat/)
  assert.match(freeResult.message, /Reason: free tier blocked/)
})

test('balancerPrimaryRungIsPaid handles missing proxy source and wired vs unwired proxy', () => {
  state.freeRung = false
  state.proxySource = undefined
  const missingProxy = balancerPrimaryRungIsPaid()
  assert.equal(missingProxy.passed, false)
  assert.equal(missingProxy.results.length, 2)
  assert.equal(missingProxy.results[1]!.name, 'the balancer proxy is readable')
  assert.equal(missingProxy.results[1]!.passed, false)

  state.proxySource = `import { primaryRungVerdict } from './rung-policy.mts'\nprimaryRungVerdict()\n`
  const passing = balancerPrimaryRungIsPaid()
  assert.equal(passing.passed, true)
  assert.equal(passing.results.length, 3)

  state.proxySource = `import { primaryRungVerdict } from './rung-policy.mts'\n`
  const failing = balancerPrimaryRungIsPaid()
  assert.equal(failing.passed, false)
  assert.equal(failing.results[2]!.passed, false)
})

test('main entrypoint and --quiet behavior return expected exit codes and logs', async t => {
  const prevArgv = [...process.argv]
  t.after(() => {
    process.argv = prevArgv
  })

  // isMainModule ran runMain at import time
  assert.equal(state.runMainCalls.length, 1)

  // Passing, loud
  state.freeRung = false
  state.proxySource = `import { primaryRungVerdict } from './rung-policy.mts'\nprimaryRungVerdict()\n`
  state.infos = []
  state.errors = []
  process.argv = prevArgv.filter(arg => arg !== '--quiet')
  assert.equal(await state.runMainCalls[0]!.fn(), 0)
  assert.equal(state.infos.length, 4)
  assert.match(state.infos[3]!, /all checks passed/)
  assert.deepEqual(state.errors, [])

  // Passing, quiet
  state.infos = []
  state.errors = []
  process.argv = [...prevArgv, '--quiet']
  assert.equal(await main(), 0)
  assert.deepEqual(state.infos, [])
  assert.deepEqual(state.errors, [])

  // Failing, loud
  state.freeRung = true
  state.proxySource = `const x = 1\n`
  state.infos = []
  state.errors = []
  process.argv = prevArgv.filter(arg => arg !== '--quiet')
  assert.equal(await main(), 1)
  assert.equal(state.infos.length, 3)
  assert.match(state.infos[0]!, /✗/)
  assert.deepEqual(state.errors, [])

  // Failing, quiet
  state.infos = []
  state.errors = []
  process.argv = [...prevArgv, '--quiet']
  assert.equal(await main(), 1)
  assert.deepEqual(state.infos, [])
  assert.deepEqual(state.errors, [
    'balancer-primary-rung-is-paid: 3 check(s) failed',
  ])
})
