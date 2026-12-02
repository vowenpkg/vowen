import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type {
  UsageScan,
  UsageTotals,
} from '../../../../.vowen/scripts/spend/claude-usage.mts'

interface UsageCoverageMockState {
  errors: string[]
  fails: string[]
  loadPricingImpl: () => PricingData
  logs: string[]
  runMainCalls: Array<{ fn: () => Promise<number>; meta: ScriptMeta }>
  scanCalls: Array<{
    fromMs: number
    root: string | undefined
    toMs: number
  }>
  scanUsageImpl: (
    fromMs: number,
    toMs: number,
    root?: string,
  ) => Promise<UsageScan>
}

function emptyTotals(requests = 0): UsageTotals {
  return {
    cacheRead: 0,
    cacheWrite: 0,
    input: 0,
    output: 0,
    requests,
  }
}

function makeScan(
  filesScanned: number,
  entries: Array<[string, UsageTotals]> = [],
): UsageScan {
  return {
    byDay: new Map(),
    byModel: new Map(entries),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 0,
    },
    filesScanned,
    totals: emptyTotals(),
  }
}

const MOCK_KEY = Symbol.for('vowen.test.pricedModelsCoverObservedUsage')
const state: UsageCoverageMockState = {
  errors: [],
  fails: [],
  loadPricingImpl: () => ({
    currency: 'USD',
    schemaVersion: 2,
    services: {},
    unit: 'per_mtok',
  }),
  logs: [],
  runMainCalls: [],
  scanCalls: [],
  scanUsageImpl: async () => makeScan(0),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/priced-models-cover-observed-usage.mts'),
).href
const UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const ESTIMATE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'estimate-ai-cost.mts'),
).href
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pm-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            getDefaultFormatting,
            stringifyWithFormatting,
          } from ${JSON.stringify(UTILS_URL)}
          const s = globalThis[Symbol.for('vowen.test.pricedModelsCoverObservedUsage')]
          export function getDefaultLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              log: msg => s.logs.push(msg),
              step: msg => s.logs.push(msg),
              substep: msg => s.errors.push(msg),
              warn: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:pm-estimate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { findModelPricing } from ${JSON.stringify(ESTIMATE_URL)}
          const s = globalThis[Symbol.for('vowen.test.pricedModelsCoverObservedUsage')]
          export function loadPricing() { return s.loadPricingImpl() }
        `,
      }
    }
    if (url === 'mock:pm-claude-usage') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pricedModelsCoverObservedUsage')]
          export async function scanUsage(fromMs, toMs, root) {
            s.scanCalls.push({ fromMs, root, toMs })
            return s.scanUsageImpl(fromMs, toMs, root)
          }
        `,
      }
    }
    if (url === 'mock:pm-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pm-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(RUN_URL)}
          const s = globalThis[Symbol.for('vowen.test.pricedModelsCoverObservedUsage')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:pm-utils' }
      }
      if (specifier === '../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: 'mock:pm-estimate' }
      }
      if (specifier === '../spend/claude-usage.mts') {
        return { shortCircuit: true, url: 'mock:pm-claude-usage' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pm-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pm-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  GAP_REASON_TEXT,
  MS_PER_DAY,
  OBSERVED_WINDOW_DAYS,
  PRICING_FILE,
  classifyModelCoverage,
  flagValue,
  isPriceExempt,
  main,
  measureModelCoverage,
  modelCoverageGaps,
  renderCoverageReport,
  reportCoverage,
  resolveWindowDays,
} =
  await import('../../../../.vowen/scripts/check/priced-models-cover-observed-usage.mts')

function makePricing(): PricingData {
  return {
    currency: 'USD',
    schemaVersion: 2,
    services: {
      anthropic: {
        aliases: {
          'claude-sonnet-alias': 'claude-sonnet-4-6',
        },
        displayName: 'Anthropic',
        kind: 'per-token',
        models: {
          'claude-plan-only': {
            billing: 'plan',
          },
          'claude-rateless': {
            contextWindow: 200_000,
          },
          'claude-rateless-partial': {
            inputPerMtok: 3,
          },
          'claude-sonnet-4-6': {
            inputPerMtok: 3,
            outputPerMtok: 15,
          },
        },
        pricingSource: 'https://example.com/anthropic',
        snapshot: '2026-11-28',
      },
      local: {
        displayName: 'Local',
        kind: 'free',
        models: {
          'free-model': {
            inputPerMtok: 0,
            outputPerMtok: 0,
          },
        },
        pricingSource: 'https://example.com/local',
        snapshot: '2026-11-28',
      },
    },
    unit: 'per_mtok',
  }
}

function resetState(t: { after: (fn: () => void) => void }): void {
  const originalArgv = [...process.argv]
  t.after(() => {
    process.argv = originalArgv
    state.errors = []
    state.fails = []
    state.logs = []
    state.scanCalls = []
  })
  state.errors = []
  state.fails = []
  state.logs = []
  state.scanCalls = []
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('priced-models-cover-observed-usage', () => {
  it('identifies exempt transcript markers and routers', () => {
    assert.equal(isPriceExempt('<synthetic>'), true)
    assert.equal(isPriceExempt('unknown'), true)
    assert.equal(isPriceExempt('firerouter'), true)
    assert.equal(isPriceExempt('claude-sonnet-4-6'), false)
  })

  it('parses CLI flag values and resolves lookback windows', () => {
    assert.equal(flagValue(['--days', '14', '--json'], '--days'), '14')
    assert.equal(flagValue(['--days'], '--days'), undefined)
    assert.equal(flagValue(['--json'], '--days'), undefined)

    assert.equal(resolveWindowDays(undefined), OBSERVED_WINDOW_DAYS)
    assert.equal(resolveWindowDays('abc'), OBSERVED_WINDOW_DAYS)
    assert.equal(resolveWindowDays('0'), OBSERVED_WINDOW_DAYS)
    assert.equal(resolveWindowDays('-3'), OBSERVED_WINDOW_DAYS)
    assert.equal(resolveWindowDays('14'), 14)
  })

  it('classifies model pricing coverage across priced, aliased, plan, rateless, and unpriced models', () => {
    const pricing = makePricing()

    assert.equal(classifyModelCoverage(pricing, 'claude-sonnet-4-6'), undefined)
    assert.equal(
      classifyModelCoverage(pricing, 'anthropic/claude-sonnet-4-6'),
      undefined,
    )
    assert.equal(
      classifyModelCoverage(pricing, 'claude-sonnet-alias'),
      undefined,
    )
    assert.equal(classifyModelCoverage(pricing, 'free-model'), undefined)
    assert.equal(classifyModelCoverage(pricing, 'claude-plan-only'), undefined)
    assert.equal(classifyModelCoverage(pricing, 'claude-rateless'), 'rateless')
    assert.equal(
      classifyModelCoverage(pricing, 'claude-rateless-partial'),
      'rateless',
    )
    assert.equal(classifyModelCoverage(pricing, 'missing-model'), 'unpriced')
  })

  it('computes gaps sorted busiest first while skipping exempt and covered models', () => {
    const pricing = makePricing()
    const byModel = new Map<string, UsageTotals>([
      ['<synthetic>', emptyTotals(500)],
      ['unknown', emptyTotals(400)],
      ['firerouter', emptyTotals(300)],
      ['claude-sonnet-4-6', emptyTotals(200)],
      ['claude-rateless', emptyTotals(12)],
      ['missing-busiest', emptyTotals(85)],
      ['missing-quiet', emptyTotals(3)],
    ])

    assert.deepEqual(modelCoverageGaps(pricing, byModel), [
      { model: 'missing-busiest', reason: 'unpriced', requests: 85 },
      { model: 'claude-rateless', reason: 'rateless', requests: 12 },
      { model: 'missing-quiet', reason: 'unpriced', requests: 3 },
    ])
  })

  it('measureModelCoverage delegates to scanUsage with optional now and transcriptRoot', async t => {
    resetState(t)
    const pricing = makePricing()

    // Empty scan (no transcripts) with explicit now + transcriptRoot
    const fixedNow = 1_700_000_000_000
    state.scanUsageImpl = async () => makeScan(0)
    const skippedRes = await measureModelCoverage({
      now: fixedNow,
      pricing,
      transcriptRoot: '/tmp/fake-transcripts',
      windowDays: 7,
    })
    assert.deepEqual(skippedRes, {
      filesScanned: 0,
      gaps: [],
      observedModels: 0,
      skipped: 'no-transcripts',
      windowDays: 7,
    })
    assert.deepEqual(state.scanCalls, [
      {
        fromMs: fixedNow - 7 * MS_PER_DAY,
        root: '/tmp/fake-transcripts',
        toMs: fixedNow,
      },
    ])

    // Non-empty scan with default now + default transcriptRoot
    state.scanCalls = []
    state.scanUsageImpl = async () =>
      makeScan(4, [
        ['claude-sonnet-4-6', emptyTotals(10)],
        ['unpriced-id', emptyTotals(5)],
      ])
    const measuredRes = await measureModelCoverage({
      pricing,
      windowDays: 3,
    })
    assert.equal(measuredRes.filesScanned, 4)
    assert.equal(measuredRes.observedModels, 2)
    assert.equal(measuredRes.skipped, undefined)
    assert.equal(measuredRes.windowDays, 3)
    assert.deepEqual(measuredRes.gaps, [
      { model: 'unpriced-id', reason: 'unpriced', requests: 5 },
    ])
    assert.equal(state.scanCalls.length, 1)
    assert.equal(state.scanCalls[0]!.root, undefined)
    assert.equal(
      state.scanCalls[0]!.toMs - state.scanCalls[0]!.fromMs,
      3 * MS_PER_DAY,
    )
  })

  it('renders formatted coverage failure reports with default and explicit windowDays', () => {
    const report = renderCoverageReport([
      { model: 'very-long-model-id', reason: 'unpriced', requests: 42 },
      { model: 'short', reason: 'rateless', requests: 7 },
    ])
    assert.match(
      report,
      new RegExp(`in the last ${OBSERVED_WINDOW_DAYS} day\\(s\\)`),
    )
    assert.match(report, new RegExp(PRICING_FILE.replaceAll('.', '\\.')))
    assert.match(
      report,
      new RegExp(
        `very-long-model-id  42 request\\(s\\), ${GAP_REASON_TEXT.unpriced}`,
      ),
    )
    assert.match(
      report,
      new RegExp(
        `short               7 request\\(s\\), ${GAP_REASON_TEXT.rateless}`,
      ),
    )
    assert.match(report, /Fix:\s+run \/update-pricing/)

    const customReport = renderCoverageReport(
      [{ model: 'm1', reason: 'unpriced', requests: 1 }],
      { windowDays: 14 },
    )
    assert.match(customReport, /in the last 14 day\(s\)/)
  })

  it('reportCoverage handles JSON, skips, failures, and quiet/non-quiet passes', t => {
    resetState(t)

    // JSON output writes to process.stdout
    const written: string[] = []
    t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array): boolean => {
        written.push(String(chunk))
        return true
      },
    )
    const sampleResult = {
      filesScanned: 2,
      gaps: [],
      observedModels: 1,
      skipped: undefined,
      windowDays: 7,
    }
    reportCoverage(sampleResult, { json: true })
    assert.equal(written.length, 1)
    assert.deepEqual(JSON.parse(written[0]!), {
      filesScanned: 2,
      gaps: [],
      observedModels: 1,
      windowDays: 7,
    })

    // no-pricing-data: non-quiet logs, quiet is silent
    reportCoverage(
      {
        filesScanned: 0,
        gaps: [],
        observedModels: 0,
        skipped: 'no-pricing-data',
        windowDays: 7,
      },
      { quiet: false },
    )
    assert.equal(state.logs.length, 1)
    assert.match(
      state.logs[0]!,
      /no \.vowen\/scripts\/constants\/model-pricing\.json here/,
    )

    state.logs = []
    reportCoverage(
      {
        filesScanned: 0,
        gaps: [],
        observedModels: 0,
        skipped: 'no-pricing-data',
        windowDays: 7,
      },
      { quiet: true },
    )
    assert.equal(state.logs.length, 0)

    // no-transcripts: logs SKIPPED loudly
    reportCoverage({
      filesScanned: 0,
      gaps: [],
      observedModels: 0,
      skipped: 'no-transcripts',
      windowDays: 5,
    })
    assert.equal(state.logs.length, 1)
    assert.match(
      state.logs[0]!,
      /SKIPPED: no local session transcripts in the last 5 day\(s\)/,
    )

    // gaps present: calls logger.fail and logger.error
    reportCoverage({
      filesScanned: 3,
      gaps: [{ model: 'unpriced-x', reason: 'unpriced', requests: 9 }],
      observedModels: 2,
      skipped: undefined,
      windowDays: 7,
    })
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /has no usable price/)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /unpriced-x/)

    // passing run with quiet=true: silent
    reportCoverage(sampleResult, { quiet: true })

    // passing run with quiet=false: invokes debugNs
    const debugCalls: Array<[string, string]> = []
    const g = globalThis as Record<string, unknown>
    const prevDebugNs = g['debugNs']
    t.after(() => {
      if (prevDebugNs === undefined) {
        delete g['debugNs']
      } else {
        g['debugNs'] = prevDebugNs
      }
    })
    g['debugNs'] = (ns: string, msg: string) => {
      debugCalls.push([ns, msg])
    }
    reportCoverage(sampleResult)
    assert.deepEqual(debugCalls, [
      [
        'vowen:check',
        '[priced-models-cover-observed-usage] all 1 model(s) billed in the last 7 day(s) are priced (2 transcript(s) read).',
      ],
    ])
  })

  it('main() returns 0 on missing pricing or full coverage, 1 on gaps, and wires runMain', async t => {
    resetState(t)

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')

    // loadPricing throws -> returns 0 via captured runMain callback
    state.loadPricingImpl = () => {
      throw new Error('no pricing')
    }
    process.argv = [
      'node',
      'priced-models-cover-observed-usage.mts',
      '--days',
      '5',
    ]
    const skipExit = await state.runMainCalls[0]!.fn()
    assert.equal(skipExit, 0)
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0]!, /nothing to cover/)

    // Coverage passes -> returns 0
    state.logs = []
    state.loadPricingImpl = makePricing
    state.scanUsageImpl = async () =>
      makeScan(2, [['claude-sonnet-4-6', emptyTotals(4)]])
    process.argv = ['node', 'priced-models-cover-observed-usage.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(state.fails.length, 0)

    // Coverage has gaps -> returns 1 and writes JSON when --json requested
    const written: string[] = []
    t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array): boolean => {
        written.push(String(chunk))
        return true
      },
    )
    state.scanUsageImpl = async () =>
      makeScan(2, [['unpriced-model', emptyTotals(3)]])
    process.argv = [
      'node',
      'priced-models-cover-observed-usage.mts',
      '--days',
      '10',
      '--json',
    ]
    assert.equal(await main(), 1)
    assert.equal(written.length, 1)
    const parsed = JSON.parse(written[0]!) as {
      gaps: Array<{ model: string }>
      windowDays: number
    }
    assert.equal(parsed.windowDays, 10)
    assert.equal(parsed.gaps[0]!.model, 'unpriced-model')
  })
})
