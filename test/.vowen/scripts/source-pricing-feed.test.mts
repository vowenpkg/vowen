import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  PricingFile,
  ServiceEntry,
} from '../../../.vowen/scripts/estimate-ai-cost.mts'

interface PricingFeedMockState {
  getScriptArgs: () => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  loadPricing: () => Partial<PricingFile>
  logs: Array<{
    level: 'error' | 'fail' | 'info' | 'log' | 'warn'
    message: string
  }>
  run: (argv: string[]) => Promise<string>
  runCalls: string[][]
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/source-pricing-feed.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.source-pricing-feed.mocks')

const DEFAULT_PRICING: PricingFile = {
  _meta: {
    asOf: '2026-11-01',
    note: 'test pricing',
  },
  models: {},
  services: {
    anthropic: {
      displayName: 'Anthropic',
      pricingSource: 'https://anthropic.com/pricing',
    },
    openai: {
      displayName: 'OpenAI',
      pricingSource: 'https://openai.com/api/pricing',
    },
  },
}

const state: PricingFeedMockState = {
  getScriptArgs: () => [],
  isMainModule: () => true,
  loadPricing: () => DEFAULT_PRICING,
  logs: [],
  run: async () => '{"ok":true}',
  runCalls: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.source-pricing-feed.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
export function getScriptLogger() {
  return {
    error(message) {
      state.logs.push({ level: 'error', message: String(message) })
    },
    fail(message) {
      state.logs.push({ level: 'fail', message: String(message) })
    },
    info(message) {
      state.logs.push({ level: 'info', message: String(message) })
    },
    log(message) {
      state.logs.push({ level: 'log', message: String(message) })
    },
    warn(message) {
      state.logs.push({ level: 'warn', message: String(message) })
    },
  }
}
`)

const ESTIMATE_COST_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.source-pricing-feed.mocks')]
export function loadPricing() {
  return state.loadPricing()
}
`)

const RECENCY_CLI_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.source-pricing-feed.mocks')]
export async function run(argv) {
  state.runCalls.push([...argv])
  return state.run(argv)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.source-pricing-feed.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.source-pricing-feed.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './estimate-ai-cost.mts') {
        return { shortCircuit: true, url: ESTIMATE_COST_MOCK_URL }
      }
      if (specifier === './researching-recency/cli.mts') {
        return { shortCircuit: true, url: RECENCY_CLI_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const feedModule =
  await import('../../../.vowen/scripts/source-pricing-feed.mts')

function resetState(): void {
  state.getScriptArgs = () => []
  state.loadPricing = () => DEFAULT_PRICING
  state.logs.length = 0
  state.run = async () => '{"ok":true}'
  state.runCalls.length = 0
}

test('entrypoint guard registers main runner with SCRIPT_META and invokes main', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /researching-recency feed/)
  assert.match(entry.meta.help, /source-pricing-feed\.mts/)

  state.run = async () => 'compact-from-entrypoint'
  await entry.fn()
  assert.equal(state.runCalls.length, 1)
  assert.deepEqual(state.logs, [
    { level: 'log', message: 'compact-from-entrypoint' },
  ])
})

test('buildPricingPlan builds deterministic pricing query plan', () => {
  const service: ServiceEntry = {
    displayName: 'Example AI',
    pricingSource: 'https://example.test/pricing',
  }
  const plan = feedModule.buildPricingPlan('example', service)
  assert.equal(plan.freshnessMode, 'balancedRecent')
  assert.equal(plan.intent, 'overview')
  assert.equal(plan.rawTopic, 'Example AI API token pricing')
  assert.deepEqual(plan.sourceWeights, {})
  assert.deepEqual(plan.notes, [
    'Sourcing current per-token list prices for example (Example AI).',
    'Cross-check against the vendor pricing page: https://example.test/pricing.',
    'Extract input/output USD per million tokens per model; do not guess.',
  ])
  assert.deepEqual(plan.subqueries, [
    {
      label: 'list-prices',
      rankingQuery: 'Example AI API pricing per million tokens',
      searchQuery: 'Example AI API pricing per million tokens input output',
      sources: ['web', 'hackernews', 'lobsters'],
      weight: 1,
    },
    {
      label: 'price-change',
      rankingQuery: 'Example AI price change',
      searchQuery: 'Example AI API price change announcement 2026',
      sources: ['web', 'hackernews', 'reddit'],
      weight: 0.8,
    },
  ])
})

test('flag reads named argument values and handles missing or dangling flags', () => {
  assert.equal(
    feedModule.flag(['--service', 'openai', '--depth', 'deep'], '--service'),
    'openai',
  )
  assert.equal(feedModule.flag(['--service', 'openai'], '--days'), undefined)
  assert.equal(feedModule.flag(['--service'], '--service'), undefined)
})

test('main passes default and explicit CLI flags to researching-recency runner', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  state.getScriptArgs = () => [
    '--service',
    'openai',
    '--depth',
    'deep',
    '--days',
    '45',
  ]
  state.run = async () => 'openai-envelope'
  await feedModule.main()

  assert.equal(state.runCalls.length, 1)
  const call = state.runCalls[0]!
  assert.equal(call[0], 'OpenAI API token pricing')
  assert.equal(call[1], '--plan')
  const parsedPlan = JSON.parse(call[2]!) as ReturnType<
    typeof feedModule.buildPricingPlan
  >
  assert.equal(parsedPlan.rawTopic, 'OpenAI API token pricing')
  assert.deepEqual(call.slice(3), [
    '--depth',
    'deep',
    '--days',
    '45',
    '--emit',
    'compact',
  ])
  assert.deepEqual(state.logs, [{ level: 'log', message: 'openai-envelope' }])
})

test('main fails softly when service is unknown or pricing.services is missing', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  state.getScriptArgs = () => ['--service', 'missing-vendor']
  await feedModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.runCalls.length, 0)
  assert.equal(state.logs.length, 1)
  assert.equal(state.logs[0]!.level, 'fail')
  assert.match(
    state.logs[0]!.message,
    /unknown service "missing-vendor"\. Known: anthropic, openai\./,
  )

  process.exitCode = undefined
  resetState()
  state.loadPricing = () => ({})
  await feedModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.runCalls.length, 0)
  assert.equal(state.logs.length, 1)
  assert.match(
    state.logs[0]!.message,
    /unknown service "anthropic"\. Known: \./,
  )
})
