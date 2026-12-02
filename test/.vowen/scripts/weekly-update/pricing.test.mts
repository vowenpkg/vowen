import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'

interface PricingMockState {
  httpTextImpl: (url: string, options?: unknown) => Promise<string>
  localAssist: boolean
  odaiBin: string | undefined
  pricingData: PricingData | (() => PricingData)
  runOdaiImpl: (
    task: string,
    input: string,
    config: unknown,
  ) => Promise<
    | { outcome: 'ok'; value: unknown }
    | { outcome: 'skipped'; reason: string }
    | { outcome: 'failed'; reason: string }
  >
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wu-pricing-'))
const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.pricing.test.mocks')

function defaultPricingData(): PricingData {
  return {
    currency: 'USD',
    schemaVersion: 2,
    services: {},
    unit: 'per-mtok',
  }
}

function createDefaultState(): PricingMockState {
  return {
    httpTextImpl: async () => '<html><body>price $1 per million</body></html>',
    localAssist: true,
    odaiBin: '/usr/local/bin/odai',
    pricingData: defaultPricingData(),
    runOdaiImpl: async () => ({ outcome: 'ok', value: { prices: {} } }),
    spawnCalls: [],
    spawnImpl: async () => ({ code: 0 }),
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../../.vowen/scripts', import.meta.url),
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/pricing.mts'),
).href
const HTTP_REQUEST_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'http-request.mts'),
).href
const PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/process.mts'),
).href
const ESTIMATE_COST_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'estimate-ai-cost.mts'),
).href
const ODAI_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/odai.mts')).href
const MOCK_PREFIX = 'mock:pricing/'

const MOCK_MODULES = new Map<string, { mockUrl: string; source: string }>([
  [
    HTTP_REQUEST_URL,
    {
      mockUrl: `${MOCK_PREFIX}http-request`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.pricing.test.mocks')]
export function httpText(url, options) {
  return s().httpTextImpl(url, options)
}
`,
    },
  ],
  [
    PROCESS_URL,
    {
      mockUrl: `${MOCK_PREFIX}process`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.pricing.test.mocks')]
export function spawn(command, args = [], options = {}) {
  s().spawnCalls.push({ command, args, options })
  return s().spawnImpl(command, args, options)
}
`,
    },
  ],
  [
    ESTIMATE_COST_URL,
    {
      mockUrl: `${MOCK_PREFIX}estimate-ai-cost`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.pricing.test.mocks')]
export function loadPricing() {
  const data = s().pricingData
  return typeof data === 'function' ? data() : data
}
`,
    },
  ],
  [
    ODAI_URL,
    {
      mockUrl: `${MOCK_PREFIX}odai`,
      source: `
const s = () => globalThis[Symbol.for('vowen.weeklyUpdate.pricing.test.mocks')]
export function localAssistEnabled() {
  return s().localAssist
}
export function resolveOdaiBin() {
  return s().odaiBin
}
export function runOdai(task, input, config) {
  return s().runOdaiImpl(task, input, config)
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_MODULES.values()].map(entry => [entry.mockUrl, entry.source]),
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mocked = MOCK_MODULES.get(resolved.url)
      if (mocked !== undefined) {
        return { shortCircuit: true, url: mocked.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  PRICING_FETCH_TIMEOUT_MS,
  PRICING_SOURCE_TEXT_LIMIT,
  PRICING_TASK_TIMEOUT_MS,
  htmlToText,
  narrowPricingText,
  runPricingRefresh,
  stalePerTokenServices,
  validatedRates,
} = await import('../../../../.vowen/scripts/weekly-update/pricing.mts')

describe('weekly-update/pricing', () => {
  after(() => {
    hooks.deregister()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('exports expected timeout and text-limit constants', () => {
    assert.equal(PRICING_TASK_TIMEOUT_MS, 60_000)
    assert.equal(PRICING_FETCH_TIMEOUT_MS, 30_000)
    assert.equal(PRICING_SOURCE_TEXT_LIMIT, 6000)
  })

  it('htmlToText strips script, style, template, and comments while collapsing whitespace', () => {
    const html = [
      '<div><!-- hidden comment -->  Hello <span>world</span>!  </div>',
      '<script>const secret = 1;</script>',
      '<style>.x { color: red; }</style>',
      '<template><p>ignored template</p></template>',
      '<p>  $3.00   per   million  </p>',
    ].join('\n')

    assert.equal(htmlToText(html), 'Hello world ! $3.00 per million')
  })

  it('narrowPricingText keeps model-id and pricing-vocab lines and clips long text', () => {
    const input = [
      'Welcome to our documentation.',
      'Use provider/model-alpha for fast responses.',
      'BARE-MODEL is also available.',
      'This line mentions Token usage.',
      'Nothing relevant here!',
      'Pricing starts at $5 per 1M.',
    ].join('\n')

    assert.equal(
      narrowPricingText(input, ['provider/model-alpha', 'bare-model']),
      [
        'Use provider/model-alpha for fast responses.',
        'BARE-MODEL is also available.',
        'This line mentions Token usage.',
        'Pricing starts at $5 per 1M.',
      ].join('\n'),
    )

    const longLine = `price ${'x'.repeat(PRICING_SOURCE_TEXT_LIMIT + 50)}`
    const clipped = narrowPricingText(longLine, ['model-a'])
    assert.equal(clipped.endsWith('\n[clipped]'), true)
    assert.equal(
      clipped.length,
      PRICING_SOURCE_TEXT_LIMIT + '\n[clipped]'.length,
    )
  })

  it('stalePerTokenServices filters plan-billed, empty-snapshot, and fresh services', () => {
    const now = new Date('2026-05-20T00:00:00Z')
    const data = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        anthropic: {
          displayName: 'Anthropic',
          kind: 'api',
          models: {
            'claude-opus': { inputPerMtok: 15, outputPerMtok: 75 },
          },
          pricingSource: 'https://anthropic.example/pricing',
          snapshot: '2026-05-05',
        },
        'empty-snap': {
          displayName: 'Empty',
          kind: 'api',
          models: {
            'm-1': { inputPerMtok: 1, outputPerMtok: 2 },
          },
          pricingSource: 'https://empty.example/pricing',
          snapshot: '',
        },
        fireworks: {
          displayName: 'Fireworks',
          kind: 'api',
          models: {
            'fw-model': { inputPerMtok: 0.5, outputPerMtok: 1.5 },
          },
          pricingSource: 'https://fireworks.example/pricing',
          snapshot: '2026-05-11',
        },
        'fresh-svc': {
          displayName: 'Fresh',
          kind: 'api',
          models: {
            'fresh-model': { inputPerMtok: 1, outputPerMtok: 2 },
          },
          pricingSource: 'https://fresh.example/pricing',
          snapshot: '2026-05-15',
        },
        'no-models': {
          displayName: 'No Models',
          kind: 'api',
          models: undefined as unknown as Record<string, never>,
          pricingSource: 'https://none.example/pricing',
          snapshot: '2026-05-01',
        },
        synthetic: {
          displayName: 'Synthetic',
          kind: 'plan',
          models: {
            'plan-model': { billing: 'plan' },
          },
          pricingSource: 'https://synthetic.example/pricing',
          snapshot: '2026-01-01',
        },
      },
      unit: 'per-mtok',
    } satisfies PricingData

    assert.deepEqual(stalePerTokenServices(data, now), [
      {
        id: 'anthropic',
        modelIds: ['claude-opus'],
        pricingSource: 'https://anthropic.example/pricing',
        snapshot: '2026-05-05',
      },
      {
        id: 'fireworks',
        modelIds: ['fw-model'],
        pricingSource: 'https://fireworks.example/pricing',
        snapshot: '2026-05-11',
      },
    ])

    assert.deepEqual(
      stalePerTokenServices({} as unknown as PricingData, now),
      [],
    )
  })

  it('validatedRates keeps only known model ids with finite non-negative numbers', () => {
    assert.deepEqual(Object.assign({}, validatedRates(undefined, ['a'])), {})
    assert.deepEqual(
      Object.assign({}, validatedRates({ prices: null }, ['a'])),
      {},
    )
    assert.deepEqual(
      Object.assign({}, validatedRates({ prices: 'bad' }, ['a'])),
      {},
    )

    const rates = validatedRates(
      {
        prices: {
          'bad-inf': { inputPerMtok: Infinity, outputPerMtok: 2 },
          'bad-neg': { inputPerMtok: 1, outputPerMtok: -1 },
          'bad-type': { inputPerMtok: '1', outputPerMtok: 2 },
          'model-a': { inputPerMtok: 0, outputPerMtok: 4.5 },
          'unknown-model': { inputPerMtok: 1, outputPerMtok: 2 },
        },
      },
      ['model-a', 'bad-inf', 'bad-neg', 'bad-type'],
    )

    assert.equal(Object.getPrototypeOf(rates), null)
    assert.deepEqual(
      { ...rates },
      { 'model-a': { inputPerMtok: 0, outputPerMtok: 4.5 } },
    )
  })

  it('runPricingRefresh skips when local assist is off, odai is missing, or loadPricing throws', async () => {
    mockState.localAssist = false
    assert.deepEqual(await runPricingRefresh({ cwd: tempRoot }), {
      outcome: 'skipped',
      reason: 'local assist not enabled (ai.localAssist)',
    })

    mockState.localAssist = true
    mockState.odaiBin = undefined
    assert.deepEqual(await runPricingRefresh({ cwd: tempRoot }), {
      outcome: 'skipped',
      reason: 'odai CLI not on PATH',
    })

    mockState.odaiBin = '/usr/local/bin/odai'
    mockState.pricingData = () => {
      throw new Error('pricing load failed')
    }
    assert.deepEqual(await runPricingRefresh({ cwd: tempRoot }), {
      outcome: 'skipped',
      reason: 'pricing load failed',
    })
  })

  it('runPricingRefresh reports all-current when no per-token service is stale', async () => {
    const today = new Date().toISOString().slice(0, 10)
    mockState.pricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        anthropic: {
          displayName: 'Anthropic',
          kind: 'api',
          models: { 'claude-opus': { inputPerMtok: 15, outputPerMtok: 75 } },
          pricingSource: 'https://anthropic.example/pricing',
          snapshot: today,
        },
      },
      unit: 'per-mtok',
    }

    const result = await runPricingRefresh({ cwd: tempRoot })
    assert.equal(result.outcome, 'ok')
    assert.match(
      result.markdown,
      /every per-token service snapshot is inside its freshness window/,
    )
  })

  it('runPricingRefresh handles missing sources and failed fetches without invoking odai', async () => {
    let odaiCalled = false
    mockState.runOdaiImpl = async () => {
      odaiCalled = true
      return { outcome: 'ok', value: {} }
    }
    mockState.httpTextImpl = async () => {
      throw new Error('network error')
    }
    mockState.pricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        'fetch-fail': {
          displayName: 'Fetch Fail',
          kind: 'api',
          models: { m1: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://fail.example/pricing',
          snapshot: '2020-01-01',
        },
        'no-source': {
          displayName: 'No Source',
          kind: 'api',
          models: { m2: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: undefined as unknown as string,
          snapshot: '2020-01-01',
        },
      },
      unit: 'per-mtok',
    }

    const result = await runPricingRefresh({ cwd: tempRoot })
    assert.equal(odaiCalled, false)
    assert.equal(result.outcome, 'ok')
    assert.match(result.markdown, /no-source: no pricingSource recorded/)
    assert.match(
      result.markdown,
      /fetch-fail: pricingSource fetch failed — left as-is \(snapshot 2020-01-01\)/,
    )
  })

  it('runPricingRefresh propagates odai skipped outcome with and without prior notes', async () => {
    mockState.pricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        svc1: {
          displayName: 'Svc1',
          kind: 'api',
          models: { m1: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://svc1.example/pricing',
          snapshot: '2020-01-01',
        },
      },
      unit: 'per-mtok',
    }
    mockState.runOdaiImpl = async () => ({
      outcome: 'skipped',
      reason: 'no backend available',
    })

    assert.deepEqual(await runPricingRefresh({ cwd: tempRoot }), {
      outcome: 'skipped',
      reason: 'no backend available',
    })

    mockState.pricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        'no-source': {
          displayName: 'No Source',
          kind: 'api',
          models: { m0: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: undefined as unknown as string,
          snapshot: '2020-01-01',
        },
        svc1: {
          displayName: 'Svc1',
          kind: 'api',
          models: { m1: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://svc1.example/pricing',
          snapshot: '2020-01-01',
        },
      },
      unit: 'per-mtok',
    }

    assert.deepEqual(await runPricingRefresh({ cwd: tempRoot }), {
      outcome: 'skipped',
      reason:
        'no backend available (- no-source: no pricingSource recorded — left as-is)',
    })
  })

  it('runPricingRefresh processes extraction results, empty rates, and price-write outcomes', async () => {
    mockState.httpTextImpl = async url =>
      `<p>${url} model-ok $2 per million model-fail-code $3 per million model-fail-throw $4 per million</p>`

    mockState.pricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        'svc-empty': {
          displayName: 'Empty',
          kind: 'api',
          models: { 'model-empty': { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://empty.example/pricing',
          snapshot: '2020-01-01',
        },
        'svc-fail-nodetail': {
          displayName: 'FailNoDetail',
          kind: 'api',
          models: { m: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://fail-nodetail.example/pricing',
          snapshot: '2020-01-01',
        },
        'svc-fail-reason': {
          displayName: 'FailReason',
          kind: 'api',
          models: { m: { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://fail-reason.example/pricing',
          snapshot: '2020-01-01',
        },
        'svc-ok': {
          displayName: 'Ok',
          kind: 'api',
          models: { 'model-ok': { inputPerMtok: 1, outputPerMtok: 2 } },
          pricingSource: 'https://ok.example/pricing',
          snapshot: '2020-01-01',
        },
        'svc-write-code1': {
          displayName: 'WriteCode1',
          kind: 'api',
          models: {
            'model-fail-code': { inputPerMtok: 1, outputPerMtok: 2 },
          },
          pricingSource: 'https://code1.example/pricing',
          snapshot: '2020-01-01',
        },
        'svc-write-throw': {
          displayName: 'WriteThrow',
          kind: 'api',
          models: {
            'model-fail-throw': { inputPerMtok: 1, outputPerMtok: 2 },
          },
          pricingSource: 'https://throw.example/pricing',
          snapshot: '2020-01-01',
        },
      },
      unit: 'per-mtok',
    }

    mockState.runOdaiImpl = async (_task, input) => {
      const parsed = JSON.parse(input) as { sourceText: string }
      if (parsed.sourceText.includes('fail-reason.example')) {
        return { outcome: 'failed', reason: 'timeout' }
      }
      if (parsed.sourceText.includes('fail-nodetail.example')) {
        return {
          outcome: 'failed',
          reason: undefined as unknown as string,
        }
      }
      if (parsed.sourceText.includes('empty.example')) {
        return { outcome: 'ok', value: { prices: {} } }
      }
      if (parsed.sourceText.includes('ok.example')) {
        return {
          outcome: 'ok',
          value: {
            prices: { 'model-ok': { inputPerMtok: 2, outputPerMtok: 6 } },
          },
        }
      }
      if (parsed.sourceText.includes('code1.example')) {
        return {
          outcome: 'ok',
          value: {
            prices: {
              'model-fail-code': { inputPerMtok: 3, outputPerMtok: 9 },
            },
          },
        }
      }
      return {
        outcome: 'ok',
        value: {
          prices: {
            'model-fail-throw': { inputPerMtok: 4, outputPerMtok: 12 },
          },
        },
      }
    }

    mockState.spawnImpl = async (_cmd, args) => {
      const svcIndex = args.indexOf('--service') + 1
      const svc = args[svcIndex]
      if (svc === 'svc-write-code1') {
        return { code: 1 }
      }
      if (svc === 'svc-write-throw') {
        throw new Error('spawn boom')
      }
      return { code: 0 }
    }

    const result = await runPricingRefresh({ cwd: tempRoot })
    assert.equal(result.outcome, 'ok')
    assert.match(
      result.markdown,
      /svc-empty: the page priced nothing on the committed list — left as-is/,
    )
    assert.match(
      result.markdown,
      /svc-fail-nodetail: extraction failed \(no detail\) — left as-is/,
    )
    assert.match(
      result.markdown,
      /svc-fail-reason: extraction failed \(timeout\) — left as-is/,
    )
    assert.match(
      result.markdown,
      /svc-ok: refreshed 1 model rate\(s\) and restamped the snapshot/,
    )
    assert.match(
      result.markdown,
      /svc-write-code1: update-model-pricing write failed — left as-is/,
    )
    assert.match(
      result.markdown,
      /svc-write-throw: update-model-pricing write failed — left as-is/,
    )
    assert.equal(mockState.spawnCalls.length, 3)
  })
})
