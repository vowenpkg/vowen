import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { PricingData } from '../../../.vowen/scripts/estimate-ai-cost.mts'
import { getDefaultLogger } from '../../../.vowen/scripts/logger/default.mts'
import type {
  AccountIdentity,
  BudgetConfig,
  DedupDiagnostics,
  UsageScan,
  UsageTotals,
} from '../../../.vowen/scripts/spend/claude-usage.mts'

interface ReportMockState {
  budgetConfigPaths?: (() => string[]) | undefined
  loadPricing?: (() => PricingData) | undefined
  readAccountIdentity?: (() => Promise<AccountIdentity | undefined>) | undefined
  readBudgetConfig?:
    | ((candidates?: string[]) => Promise<BudgetConfig | undefined>)
    | undefined
  scanUsage?: ((fromMs: number, toMs: number) => Promise<UsageScan>) | undefined
}

const MOCK_STATE_KEY = Symbol.for('vowen.reportClaudeUsage.test.mocks')
const mockState = ((globalThis as Record<symbol, unknown>)[MOCK_STATE_KEY] ??=
  {}) as ReportMockState

const REPORT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/report-claude-usage.mts', import.meta.url),
)
const REPORT_URL = pathToFileURL(REPORT_PATH).href
const MOCK_QUERY = '?vowen-report-claude-usage-mock=1'

function scriptUrl(relPath: string): string {
  return new URL(`../../../.vowen/scripts/${relPath}`, import.meta.url).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('spend/claude-usage.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('spend/claude-usage.mts')}'
const state = globalThis[Symbol.for('vowen.reportClaudeUsage.test.mocks')]
export const billsMarginalMoney = real.billsMarginalMoney
export const costUsage = real.costUsage
export const dedupKeyIsSound = real.dedupKeyIsSound
export const renderSpendMeter = real.renderSpendMeter
export const tierFor = real.tierFor
export function budgetConfigPaths(env) {
  return state.budgetConfigPaths
    ? state.budgetConfigPaths(env)
    : real.budgetConfigPaths(env)
}
export async function readBudgetConfig(candidates) {
  return state.readBudgetConfig
    ? state.readBudgetConfig(candidates)
    : real.readBudgetConfig(candidates)
}
export async function scanUsage(fromMs, toMs, root) {
  return state.scanUsage
    ? state.scanUsage(fromMs, toMs, root)
    : real.scanUsage(fromMs, toMs, root)
}
export async function readAccountIdentity(profilePath) {
  return state.readAccountIdentity
    ? state.readAccountIdentity(profilePath)
    : real.readAccountIdentity(profilePath)
}
`,
  ],
  [
    `${scriptUrl('estimate-ai-cost.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('estimate-ai-cost.mts')}'
const state = globalThis[Symbol.for('vowen.reportClaudeUsage.test.mocks')]
export const findModelPricing = real.findModelPricing
export function loadPricing() {
  return state.loadPricing ? state.loadPricing() : real.loadPricing()
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REPORT_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const report = await import('../../../.vowen/scripts/report-claude-usage.mts')
const { loadPricing } =
  await import('../../../.vowen/scripts/estimate-ai-cost.mts')

function resetMocks(): void {
  mockState.budgetConfigPaths = undefined
  mockState.loadPricing = undefined
  mockState.readAccountIdentity = undefined
  mockState.readBudgetConfig = undefined
  mockState.scanUsage = undefined
}

function makeTotals(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return {
    cacheRead: 0,
    cacheWrite: 0,
    input: 0,
    output: 0,
    requests: 0,
    ...overrides,
  }
}

function makeDedup(
  overrides: Partial<DedupDiagnostics> = {},
): DedupDiagnostics {
  return {
    duplicatesDropped: 0,
    keylessRecords: 0,
    multiRequestMessageIds: 0,
    recordsSeen: 0,
    ...overrides,
  }
}

function makeBudget(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    ceiling: { daily: 200, monthly: 1000 },
    emergencyPerGrant: 50,
    emergencyReserve: 200,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: 100, monthly: 500 },
    target: { daily: 50, monthly: 200 },
    warnEveryPct: 10,
    ...overrides,
  }
}

function makeScan(overrides: Partial<UsageScan> = {}): UsageScan {
  return {
    byDay: new Map(),
    byModel: new Map(),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: makeDedup(),
    filesScanned: 0,
    totals: makeTotals(),
    ...overrides,
  }
}

test('TIER_PALETTE_SLOT, METER_PALETTE_ANSI, and meterPaletteSlot map tiers and remaining fractions', () => {
  assert.deepEqual(report.TIER_PALETTE_SLOT, {
    ceiling: 'error',
    stretch: 'warning',
    target: 'info',
  })
  assert.equal(typeof report.METER_PALETTE_ANSI.error, 'string')
  assert.equal(typeof report.METER_PALETTE_ANSI.warning, 'string')
  assert.equal(typeof report.METER_PALETTE_ANSI.info, 'string')

  assert.equal(report.meterPaletteSlot(-0.1), 'error')
  assert.equal(report.meterPaletteSlot(0.09), 'error')
  assert.equal(report.meterPaletteSlot(0.1), 'warning')
  assert.equal(report.meterPaletteSlot(0.349), 'warning')
  assert.equal(report.meterPaletteSlot(0.35), 'info')
  assert.equal(report.meterPaletteSlot(1), 'info')
})

test('monthToDateWindow spans local midnight on the 1st through now', () => {
  const now = new Date(2026, 4, 15, 14, 30, 5, 250)
  const expectedStart = new Date(2026, 4, 1, 0, 0, 0, 0).getTime()
  assert.deepEqual(report.monthToDateWindow(now), {
    fromMs: expectedStart,
    toMs: now.getTime(),
  })
})

test('summarizeSpend, compareModelSpend, and unpricedModels sort and attribute spend', () => {
  const pricing = loadPricing()
  const emptySummary = report.summarizeSpend(makeScan(), pricing)
  assert.deepEqual(emptySummary.models, [])
  assert.equal(emptySummary.pricedUsd, 0)
  assert.equal(emptySummary.requests, 0)
  assert.equal(emptySummary.unpricedRequests, 0)

  const zeroTokenScan = makeScan({
    byModel: new Map([['claude-haiku-4-5', makeTotals({ requests: 2 })]]),
    totals: makeTotals({ requests: 2 }),
  })
  const zeroSummary = report.summarizeSpend(zeroTokenScan, pricing)
  assert.equal(zeroSummary.pricedUsd, 0)
  assert.equal(zeroSummary.models[0]?.sharePct, 0)

  const scan = makeScan({
    byModel: new Map([
      ['unknown-small', makeTotals({ requests: 3 })],
      [
        'claude-haiku-4-5',
        makeTotals({ input: 1_000_000, output: 100_000, requests: 10 }),
      ],
      ['unknown-large', makeTotals({ requests: 12 })],
      [
        'claude-opus-5',
        makeTotals({ input: 1_000_000, output: 1_000_000, requests: 4 }),
      ],
    ]),
    totals: makeTotals({ input: 2_000_000, output: 1_100_000, requests: 29 }),
  })

  const summary = report.summarizeSpend(scan, pricing)
  assert.equal(summary.requests, 29)
  assert.equal(summary.unpricedRequests, 15)
  assert.ok(summary.pricedUsd > 0)
  assert.deepEqual(
    summary.models.map(row => row.model),
    ['claude-opus-5', 'claude-haiku-4-5', 'unknown-large', 'unknown-small'],
  )
  const opusShare = summary.models[0]!.sharePct
  const haikuShare = summary.models[1]!.sharePct
  assert.ok(Math.abs(opusShare + haikuShare - 100) < 1e-9)
  assert.equal(summary.models[2]!.usd, undefined)
  assert.equal(summary.models[2]!.sharePct, 0)

  const unpriced = report.unpricedModels(summary)
  assert.deepEqual(
    unpriced.map(row => row.model),
    ['unknown-large', 'unknown-small'],
  )

  // Missing multipliers entry falls back to `{}`.
  const minimalPricing: PricingData = {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: {
      custom: {
        displayName: 'Custom',
        kind: 'custom',
        pricingSource: 'https://example.invalid',
        snapshot: '2026-01-01',
        models: {
          'm-1': { inputPerMtok: 2, outputPerMtok: 4 },
        },
      },
    },
  }
  const minScan = makeScan({
    byModel: new Map([
      ['m-1', makeTotals({ input: 1_000_000, output: 500_000, requests: 1 })],
    ]),
    totals: makeTotals({ input: 1_000_000, output: 500_000, requests: 1 }),
  })
  assert.equal(report.summarizeSpend(minScan, minimalPricing).pricedUsd, 4)

  // Direct compareModelSpend branch checks.
  const pricedA = {
    model: 'a',
    sharePct: 50,
    totals: makeTotals({ requests: 1 }),
    usd: 10,
  }
  const pricedB = {
    model: 'b',
    sharePct: 50,
    totals: makeTotals({ requests: 2 }),
    usd: 25,
  }
  const unpricedA = {
    model: 'ua',
    sharePct: 0,
    totals: makeTotals({ requests: 3 }),
    usd: undefined,
  }
  const unpricedB = {
    model: 'ub',
    sharePct: 0,
    totals: makeTotals({ requests: 7 }),
    usd: undefined,
  }
  assert.equal(report.compareModelSpend(unpricedA, unpricedB), 4)
  assert.equal(report.compareModelSpend(unpricedA, pricedA), 1)
  assert.equal(report.compareModelSpend(pricedA, unpricedA), -1)
  assert.equal(report.compareModelSpend(pricedA, pricedB), 15)
})

test('soundnessSuffix distinguishes sound, multi-request, and keyless scans', () => {
  assert.equal(report.soundnessSuffix(makeDedup()), '')
  assert.equal(
    report.soundnessSuffix(makeDedup({ multiRequestMessageIds: 2 })),
    ' · 🚨 dedup key unsound, total UNDERSTATES',
  )
  assert.equal(
    report.soundnessSuffix(makeDedup({ keylessRecords: 1 })),
    ' · 🚨 dedup key unsound, total OVERSTATES',
  )
})

test('boltColor, paintMeterLabel, paintMeterRamp, and paintMeterBar format ANSI gradients', () => {
  assert.equal(report.BOLT_PULSE_MS, 6000)
  assert.equal(report.boltColor(0), '\u001B[38;2;140;80;255m')
  assert.equal(report.boltColor(1500), '\u001B[38;2;118;123;253m')
  assert.equal(report.boltColor(3000), '\u001B[38;2;96;165;250m')
  assert.equal(report.boltColor(4500), '\u001B[38;2;118;123;253m')

  assert.equal(report.paintMeterLabel(''), '')
  assert.equal(
    report.paintMeterLabel('opus'),
    '\u001B[38;2;150;172;255mopus\u001B[39m',
  )

  const noBracket = report.paintMeterRamp('⚡ █▓▒░x', 0)
  assert.ok(noBracket.includes('\u001B[38;2;140;80;255m⚡\u001B[39m'))
  assert.ok(noBracket.includes('\u001B[38;2;59;91;253m█\u001B[39m'))
  assert.ok(noBracket.includes('\u001B[38;2;99;128;254m▓\u001B[39m'))
  assert.ok(noBracket.includes('\u001B[38;2;99;128;254m▒\u001B[39m'))
  assert.ok(noBracket.includes('\u001B[38;2;150;172;255m░\u001B[39m'))
  assert.ok(noBracket.endsWith('x'))

  const noReading = report.paintMeterRamp('[█]', 0)
  assert.ok(noReading.endsWith(']\u001B[39m'))

  const withReading = report.paintMeterRamp('⚡ [█░] 50%', 0)
  assert.ok(withReading.endsWith('\u001B[38;2;99;128;254m 50%\u001B[39m'))

  assert.equal(
    report.paintMeterBar('no brackets', s => `<${s}>`),
    'no brackets',
  )
  assert.equal(
    report.paintMeterBar('open [ only', s => `<${s}>`),
    'open [ only',
  )
  assert.equal(
    report.paintMeterBar('⚡ [██] 50%', s => `<${s}>`),
    '⚡ <[██]> 50%',
  )
})

test('formatStatusLine, formatUnpricedBlock, formatReport, and buildUsageJson cover all variants', () => {
  const pricing = loadPricing()
  const window = {
    fromMs: Date.UTC(2026, 4, 1, 0, 0, 0),
    toMs: Date.UTC(2026, 4, 10, 12, 0, 0),
  }

  // 1. Minimal config: no budget, no account, no models, omitted optional fields.
  const emptySummary = report.summarizeSpend(makeScan(), pricing)
  const minimalStatus = report.formatStatusLine({
    dedup: makeDedup(),
    summary: emptySummary,
    window,
  })
  assert.equal(
    minimalStatus,
    '⛽ no budget configured · 0 billed request(s) month-to-date',
  )
  assert.deepEqual(report.formatUnpricedBlock(emptySummary), [])

  const minimalReport = report.formatReport({
    dedup: makeDedup(),
    summary: emptySummary,
    window,
  })
  assert.ok(
    minimalReport.includes(
      'measured: 0 deduplicated billed request(s) across 0 transcript(s)',
    ),
  )
  assert.ok(minimalReport.includes('budget: none found — looked in:'))
  assert.ok(
    minimalReport.includes(
      'account: unreadable — spend cannot be attributed to a seat',
    ),
  )
  assert.equal(
    minimalReport.some(line => line === 'by model:'),
    false,
  )

  const minimalJson = report.buildUsageJson({
    dedup: makeDedup(),
    summary: emptySummary,
    window,
  })
  assert.equal(minimalJson['account'], undefined)
  assert.deepEqual(minimalJson['budget'], {
    configured: false,
    searchedPaths: [],
  })
  assert.equal(minimalJson['filesScanned'], 0)
  assert.deepEqual(minimalJson['spend'], {
    absoluteWithheld: true,
    totalIsPartial: false,
  })

  // 2. Unpriced models with 0 total requests (share = 0) and missing budgetPaths.
  const zeroReqUnpricedSummary = {
    models: [
      {
        model: 'mystery',
        sharePct: 0,
        totals: makeTotals({ requests: 0 }),
        usd: undefined,
      },
    ],
    pricedUsd: 0,
    requests: 0,
    tokens: makeTotals(),
    unpricedRequests: 0,
  }
  const zeroReqBlock = report.formatUnpricedBlock(zeroReqUnpricedSummary)
  assert.ok(zeroReqBlock.some(line => line.includes('(0%)')))

  // 3. Rich config: budget + color tiers + absolute + unpriced + unsound + account variants.
  const scan = makeScan({
    byModel: new Map([
      [
        'claude-haiku-4-5',
        makeTotals({
          cacheRead: 500,
          cacheWrite: 200,
          input: 1_000_000,
          output: 500_000,
          requests: 4,
        }),
      ],
      ['unpriced-x', makeTotals({ requests: 2 })],
    ]),
    dedup: makeDedup({ keylessRecords: 1 }),
    filesScanned: 7,
    totals: makeTotals({
      cacheRead: 500,
      cacheWrite: 200,
      input: 1_000_000,
      output: 500_000,
      requests: 6,
    }),
  })
  const richSummary = report.summarizeSpend(scan, pricing)
  const budget = makeBudget({
    ceiling: { daily: 10, monthly: 3 },
    stretch: { daily: 5, monthly: 2 },
    target: { daily: 2, monthly: 1 },
  })

  // Target tier (colored info) vs Stretch (colored warning) vs Ceiling (colored error).
  const targetLine = report.formatStatusLine({
    budget: makeBudget({ target: { daily: 50, monthly: 1000 } }),
    color: true,
    dedup: makeDedup(),
    summary: richSummary,
    window,
  })
  assert.ok(targetLine.includes(report.METER_PALETTE_ANSI.info))

  const stretchLine = report.formatStatusLine({
    budget: makeBudget({
      stretch: { daily: 50, monthly: 1000 },
      target: { daily: 1, monthly: 1 },
    }),
    color: true,
    dedup: makeDedup(),
    summary: richSummary,
    window,
  })
  assert.ok(stretchLine.includes(report.METER_PALETTE_ANSI.warning))

  const ceilingLine = report.formatStatusLine({
    budget,
    color: true,
    dedup: makeDedup({ keylessRecords: 1 }),
    showAbsolute: true,
    summary: richSummary,
    window,
  })
  assert.ok(ceilingLine.includes(report.METER_PALETTE_ANSI.error))
  assert.ok(ceilingLine.includes('1 unpriced model(s), total is PARTIAL'))
  assert.ok(ceilingLine.includes('dedup key unsound, total OVERSTATES'))

  const noBudgetPathReport = report.formatReport({
    account: {
      billingType: undefined,
      id: 'acct-1',
      seatTier: undefined,
    },
    budgetPaths: ['/tmp/nonexistent-budget.json'],
    dedup: makeDedup(),
    filesScanned: 3,
    summary: richSummary,
    window,
  })
  assert.ok(noBudgetPathReport.includes('  /tmp/nonexistent-budget.json'))
  assert.ok(
    noBudgetPathReport.includes(
      'account acct-1 · billing unknown · spends marginal money',
    ),
  )

  const subAccountReport = report.formatReport({
    account: {
      billingType: 'subscription_quota',
      id: 'acct-2',
      seatTier: 'max_5x',
    },
    budget,
    dedup: makeDedup(),
    filesScanned: 7,
    showAbsolute: true,
    summary: richSummary,
    window,
  })
  assert.ok(subAccountReport.includes('tier: ceiling'))
  assert.ok(
    subAccountReport.includes(
      'account acct-2 · billing subscription_quota · seat max_5x · spends subscription headroom',
    ),
  )
  assert.ok(subAccountReport.some(l => l.includes('UNPRICED')))
  assert.ok(subAccountReport.some(l => l.includes('% of spend')))
  assert.ok(subAccountReport.some(l => l.includes('PARTIAL TOTAL')))

  const richJsonAbs = report.buildUsageJson({
    account: {
      billingType: 'subscription_quota',
      id: 'acct-2',
      seatTier: 'max_5x',
    },
    budget,
    dedup: makeDedup(),
    filesScanned: 7,
    showAbsolute: true,
    summary: richSummary,
    window,
  })
  assert.deepEqual(richJsonAbs['account'], {
    billingType: 'subscription_quota',
    billsMarginalMoney: false,
    id: 'acct-2',
    seatTier: 'max_5x',
  })
  assert.deepEqual(richJsonAbs['budget'], {
    configured: true,
    stretchMonthly: 2,
    targetMonthly: 1,
    tier: 'ceiling',
    warnEveryPct: 10,
  })
  assert.equal(
    (richJsonAbs['spend'] as { absoluteWithheld: boolean }).absoluteWithheld,
    false,
  )
  assert.equal(
    (richJsonAbs['spend'] as { pricedUsd?: number }).pricedUsd,
    richSummary.pricedUsd,
  )
  const modelsAbs = richJsonAbs['models'] as Array<{
    model: string
    usd?: number
  }>
  assert.equal(typeof modelsAbs[0]?.usd, 'number')
  assert.equal(modelsAbs[1]?.usd, undefined)

  const richJsonWithheld = report.buildUsageJson({
    account: {
      billingType: undefined,
      id: 'acct-1',
      seatTier: undefined,
    },
    budget,
    dedup: makeDedup(),
    showAbsolute: false,
    summary: richSummary,
    window,
  })
  assert.deepEqual(richJsonWithheld['account'], {
    billingType: undefined,
    billsMarginalMoney: true,
    id: 'acct-1',
    seatTier: undefined,
  })
  assert.equal(
    (richJsonWithheld['budget'] as { targetMonthly?: number }).targetMonthly,
    undefined,
  )
  assert.equal(
    (richJsonWithheld['spend'] as { pricedUsd?: number }).pricedUsd,
    undefined,
  )
})

test('main handles --json, --status, TTY color, all breakdowns, and empty pricing services', async t => {
  const originalArgv = process.argv
  const originalIsTTY = process.stdout.isTTY
  const logs: string[] = []
  const logMock = mock.method(getDefaultLogger(), 'log', (msg: string) => {
    logs.push(msg)
  })
  t.after(() => {
    resetMocks()
    process.argv = originalArgv
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: originalIsTTY,
    })
    logMock.mock.restore()
  })

  const sampleTotals = makeTotals({
    cacheRead: 1000,
    cacheWrite: 500,
    input: 2000,
    output: 1000,
    requests: 2,
  })
  const sampleScan = makeScan({
    byDay: new Map([['2026-05-01', sampleTotals]]),
    byModel: new Map([['claude-haiku-4-5', sampleTotals]]),
    byModelSpeed: new Map([
      [
        'claude-haiku-4-5|standard',
        { ...sampleTotals, model: 'claude-haiku-4-5', speed: 'standard' },
      ],
    ]),
    byProject: new Map([['vowen', sampleTotals]]),
    dedup: makeDedup({ duplicatesDropped: 1, recordsSeen: 3 }),
    filesScanned: 2,
    totals: sampleTotals,
  })

  mockState.budgetConfigPaths = () => ['/tmp/test-budget.json']
  mockState.readBudgetConfig = async () =>
    makeBudget({ printAbsoluteFigures: true })
  mockState.scanUsage = async () => sampleScan
  mockState.readAccountIdentity = async () => ({
    billingType: 'metered',
    id: 'acct-main',
    seatTier: 'pro',
  })

  // 1. --json mode with TTY true (color must stay disabled, absolute via budget.printAbsoluteFigures).
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value: true,
  })
  process.argv = ['node', 'report-claude-usage.mts', '--json']
  await report.main()
  assert.equal(logs.length, 1)
  const parsed = JSON.parse(logs[0]!) as {
    budget: { configured: boolean }
    spend: { absoluteWithheld: boolean }
    status: string
  }
  assert.equal(parsed.budget.configured, true)
  assert.equal(parsed.spend.absoluteWithheld, false)
  assert.equal(parsed.status.includes('\u001B['), false)

  // 2. --status plus all 4 breakdown flags.
  logs.length = 0
  process.argv = [
    'node',
    'report-claude-usage.mts',
    '--status',
    '--by-project',
    '--by-day',
    '--by-speed',
    '--dedup',
  ]
  await report.main()
  assert.equal(logs.length, 9)
  assert.ok(logs[0]!.includes(report.METER_PALETTE_ANSI.info))
  assert.ok(logs[2]!.includes('vowen'))
  assert.ok(logs[4]!.includes('2026-05-01'))
  assert.ok(logs[6]!.includes('standard'))
  assert.ok(logs[8]!.includes('dedup'))

  // 3. Default report mode with no budget, no account, and empty pricing.services.
  logs.length = 0
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value: false,
  })
  mockState.readBudgetConfig = async () => undefined
  mockState.readAccountIdentity = async () => undefined
  mockState.loadPricing = () => ({
    currency: 'USD',
    schemaVersion: 2,
    services: {},
    unit: 'per-Mtok',
  })
  process.argv = ['node', 'report-claude-usage.mts', '--by-project']
  await report.main()
  assert.equal(logs.length, 3)
  assert.ok(logs[0]!.includes('no budget configured'))
  assert.ok(logs[2]!.includes('by project'))

  // 4. Undefined pricing.services branch with --by-day.
  logs.length = 0
  mockState.loadPricing = () => ({
    currency: 'USD',
    schemaVersion: 2,
    services: undefined as unknown as PricingData['services'],
    unit: 'per-Mtok',
  })
  process.argv = ['node', 'report-claude-usage.mts', '--by-day']
  await report.main()
  assert.equal(logs.length, 3)
  assert.ok(logs[2]!.includes('by day'))
})

test('CLI entrypoint executes main via runMain and handles --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-report-claude-usage-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const mockUsagePath = path.join(dir, 'claude-usage-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const realUsageUrl = scriptUrl('spend/claude-usage.mts')

  writeFileSync(
    mockUsagePath,
    `
import * as real from ${JSON.stringify(realUsageUrl)}
export const billsMarginalMoney = real.billsMarginalMoney
export const costUsage = real.costUsage
export const dedupKeyIsSound = real.dedupKeyIsSound
export const renderSpendMeter = real.renderSpendMeter
export const tierFor = real.tierFor
export function budgetConfigPaths() {
  return [${JSON.stringify(path.join(dir, 'budget.json'))}]
}
export async function readBudgetConfig() {
  return undefined
}
export async function readAccountIdentity() {
  return undefined
}
export async function scanUsage() {
  return {
    byDay: new Map(),
    byModel: new Map(),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 0,
    },
    filesScanned: 0,
    totals: {
      cacheRead: 0,
      cacheWrite: 0,
      input: 0,
      output: 0,
      requests: 0,
    },
  }
}
`,
  )

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL === ${JSON.stringify(REPORT_URL)} &&
      specifier === './spend/claude-usage.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockUsagePath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const env = { ...process.env, HOME: dir }

  const jsonRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, REPORT_PATH, '--json'],
    { encoding: 'utf8', env },
  )
  assert.equal(jsonRes.status, 0, jsonRes.stderr)
  const parsed = JSON.parse(jsonRes.stdout) as {
    budget: { configured: boolean; searchedPaths: string[] }
    totalRequests: number
  }
  assert.equal(parsed.budget.configured, false)
  assert.deepEqual(parsed.budget.searchedPaths, [path.join(dir, 'budget.json')])
  assert.equal(parsed.totalRequests, 0)

  const helpRes = spawnSync(process.execPath, [REPORT_PATH, '--help'], {
    encoding: 'utf8',
    env,
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/report-claude-usage\.mts/,
  )
})
