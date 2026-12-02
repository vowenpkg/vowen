import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'
import type {
  BudgetConfig,
  UsageScan,
  UsageTotals,
} from '../../../../.vowen/scripts/spend/claude-usage.mts'
import type { LedgerReport } from '../../../../.vowen/scripts/spend/ledger-report.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'forecast-test-'))
const MOCK_KEY = Symbol.for('vowen.test.forecastMocks')

interface LogEntry {
  level: string
  message: string
}

interface ForecastMockState {
  budgetPaths: string[]
  formattedLedgerReport: string
  ledgerCalls: Array<{ harness: string | undefined }>
  ledgerReport: LedgerReport
  logs: LogEntry[]
  pricingOverride: PricingData | undefined
  readBudgetError: Error | undefined
  readBudgetOverride: BudgetConfig | undefined | 'real'
  scanError: Error | undefined
  scanResult: UsageScan
  scriptArgs: string[]
}

function emptyUsageScan(): UsageScan {
  const zero: UsageTotals = {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 0,
    output: 0,
    requests: 0,
  }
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
    totals: zero,
  }
}

const mockState: ForecastMockState = {
  budgetPaths: [path.join(tempRoot, 'budget.json')],
  formattedLedgerReport: 'formatted-ledger-report',
  ledgerCalls: [],
  ledgerReport: {
    billingType: undefined,
    billsMarginalMoney: undefined,
    harness: 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: 30,
  },
  logs: [],
  pricingOverride: undefined,
  readBudgetError: undefined,
  readBudgetOverride: 'real',
  scanError: undefined,
  scanResult: emptyUsageScan(),
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')

function scriptHref(rel: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, rel)).href
}

const MOCK_URLS = new Map<string, string>([
  [
    'mock:forecast-script-output',
    `
const state = globalThis[Symbol.for('vowen.test.forecastMocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function getScriptLogger() {
  return {
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
    group: message => state.logs.push({ level: 'group', message }),
    groupEnd: () => state.logs.push({ level: 'groupEnd', message: '' }),
    info: message => state.logs.push({ level: 'info', message }),
    log: message => state.logs.push({ level: 'log', message }),
    substep: message => state.logs.push({ level: 'substep', message }),
    success: message => state.logs.push({ level: 'success', message }),
    warn: message => state.logs.push({ level: 'warn', message }),
  }
}
`,
  ],
  [
    'mock:forecast-ledger-report',
    `
const state = globalThis[Symbol.for('vowen.test.forecastMocks')]
export async function buildLedgerReport(options) {
  state.ledgerCalls.push({ harness: options?.harness })
  return state.ledgerReport
}
export function formatLedgerReport() {
  return state.formattedLedgerReport
}
`,
  ],
  [
    'mock:forecast-claude-usage',
    `
import {
  costUsage,
  readBudgetConfig as realReadBudgetConfig,
} from '${scriptHref('spend/claude-usage.mts')}'
const state = globalThis[Symbol.for('vowen.test.forecastMocks')]
export { costUsage }
export function budgetConfigPaths() {
  return state.budgetPaths
}
export async function readBudgetConfig(candidates) {
  if (state.readBudgetError) {
    throw state.readBudgetError
  }
  if (state.readBudgetOverride !== 'real') {
    return state.readBudgetOverride
  }
  return realReadBudgetConfig(candidates ?? state.budgetPaths)
}
export async function scanUsage() {
  if (state.scanError) {
    throw state.scanError
  }
  return state.scanResult
}
`,
  ],
  [
    'mock:forecast-estimate-ai-cost',
    `
import {
  findModelPricing,
  loadPricing as realLoadPricing,
} from '${scriptHref('estimate-ai-cost.mts')}'
const state = globalThis[Symbol.for('vowen.test.forecastMocks')]
export { findModelPricing }
export function loadPricing() {
  return state.pricingOverride ?? realLoadPricing()
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_URLS.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/spend/forecast.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:forecast-script-output' }
      }
      if (specifier === './ledger-report.mts') {
        return { shortCircuit: true, url: 'mock:forecast-ledger-report' }
      }
      if (specifier === './claude-usage.mts') {
        return { shortCircuit: true, url: 'mock:forecast-claude-usage' }
      }
      if (specifier === '../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: 'mock:forecast-estimate-ai-cost' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  blendedRate,
  buildClaudeSpendForecast,
  dailySpendUsd,
  forecastRows,
  main,
  money,
  reportHarnessForecast,
  SCRIPT_META,
  writeAllowance,
} = await import('../../../../.vowen/scripts/spend/forecast.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.budgetPaths = [path.join(tempRoot, 'budget.json')]
  mockState.formattedLedgerReport = 'formatted-ledger-report'
  mockState.ledgerCalls.length = 0
  mockState.ledgerReport = {
    billingType: undefined,
    billsMarginalMoney: undefined,
    harness: 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: 30,
  }
  mockState.logs.length = 0
  mockState.pricingOverride = undefined
  mockState.readBudgetError = undefined
  mockState.readBudgetOverride = 'real'
  mockState.scanError = undefined
  mockState.scanResult = emptyUsageScan()
  mockState.scriptArgs = []
}

test('money rounds to whole USD with grouping', () => {
  assert.equal(money(0), '$0')
  assert.equal(money(1234.6), '$1,235')
})

test('blendedRate and dailySpendUsd weight priced models and handle empty or unpriced data', () => {
  const pricing: PricingData = {
    services: {
      anthropic: {
        displayName: 'Anthropic',
        kind: 'api',
        models: {
          'claude-sonnet-4-5': { inputPerMtok: 3, outputPerMtok: 15 },
          'claude-haiku-4-5': { inputPerMtok: 1, outputPerMtok: 5 },
          'plan-only': { billing: 'plan' },
        },
        multipliers: { cacheRead: 0.1, cacheWrite5m: 1.25 },
        pricingSource: 'test',
        snapshot: '2026-11-01',
      },
    },
  }

  assert.deepEqual(blendedRate(emptyUsageScan(), pricing), {
    inputPerMtok: 0,
    outputPerMtok: 0,
  })

  const scan = emptyUsageScan()
  scan.byModel.set('claude-sonnet-4-5', {
    cacheRead: 500_000,
    cacheWrite: 0,
    input: 500_000,
    output: 100_000,
    requests: 2,
  })
  scan.byModel.set('claude-haiku-4-5', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1_000_000,
    output: 100_000,
    requests: 1,
  })
  scan.byModel.set('plan-only', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 500_000,
    output: 50_000,
    requests: 1,
  })
  scan.byDay.set('2026-11-28', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1_000_000,
    output: 100_000,
    requests: 1,
  })

  const rate = blendedRate(scan, pricing)
  assert.equal(rate.inputPerMtok, 2)
  assert.equal(rate.outputPerMtok, 10)

  const daily = dailySpendUsd(scan, pricing)
  assert.equal(daily.get('2026-11-28'), 3)

  const noServicesPricing: PricingData = { services: {} }
  const zeroDaily = dailySpendUsd(scan, noServicesPricing)
  assert.equal(zeroDaily.get('2026-11-28'), 0)
})

test('forecastRows formats over, tight, and under verdicts', () => {
  const base = {
    allowanceUsd: 1000,
    burnUsdPerDay: 50,
    daysRemaining: 10,
    headroomUsdPerDay: 40,
    overshootUsd: 200,
    projectedUsd: 1200,
    remainingUsd: 400,
    requiredCut: 0.2,
    spentUsd: 600,
  }
  const overRows = forecastRows({ ...base, verdict: 'over' })
  assert.equal(overRows.length, 6)
  assert.match(overRows[5]!, /Verdict\s+OVER by \$200, cut 20%/)

  const tightRows = forecastRows({ ...base, verdict: 'tight' })
  assert.match(tightRows[5]!, /Verdict\s+TIGHT, inside the allowance/)

  const underRows = forecastRows({ ...base, verdict: 'under' })
  assert.match(underRows[5]!, /Verdict\s+UNDER, the current pace fits/)
})

test('writeAllowance creates a new budget file, preserves existing fields, and rejects empty candidates', async () => {
  resetMocks()
  const nowMs = Date.UTC(2026, 10, 15)
  await assert.rejects(() => writeAllowance(5000, nowMs, []), {
    message: 'no budget config path to write to',
  })

  const freshPath = path.join(tempRoot, 'nested', 'fresh-budget.json')
  mockState.budgetPaths = [freshPath]
  const writtenFresh = await writeAllowance(10_000, nowMs)
  assert.equal(writtenFresh, freshPath)
  const freshJson = JSON.parse(readFileSync(freshPath, 'utf8')) as {
    emergencyReserve: { monthly: number; perGrant: number; ttlMinutes: number }
    privacy: { printAbsoluteFigures: boolean }
    tiers: { ceiling: { monthly: number } }
    warnEveryPct: number
  }
  assert.equal(freshJson.tiers.ceiling.monthly, 10_000)
  assert.equal(freshJson.warnEveryPct, 5)
  assert.equal(freshJson.emergencyReserve.monthly, 200)
  assert.equal(freshJson.emergencyReserve.perGrant, 50)
  assert.equal(freshJson.emergencyReserve.ttlMinutes, 120)
  assert.equal(freshJson.privacy.printAbsoluteFigures, false)

  const existingPath = path.join(tempRoot, 'existing-budget.json')
  writeFileSync(
    existingPath,
    JSON.stringify({
      emergencyReserve: { monthly: 100, perGrant: 75, ttlMinutes: 240 },
      privacy: { printAbsoluteFigures: true },
      schemaVersion: 2,
      tiers: {
        ceiling: { daily: 100, monthly: 3000 },
        stretch: { daily: 95, monthly: 2850 },
        target: { daily: 90, monthly: 2700 },
      },
      warnEveryPct: 10,
    }),
    'utf8',
  )
  await writeAllowance(20_000, nowMs, [existingPath])
  const updatedJson = JSON.parse(
    readFileSync(existingPath, 'utf8'),
  ) as typeof freshJson
  assert.equal(updatedJson.tiers.ceiling.monthly, 20_000)
  assert.equal(updatedJson.warnEveryPct, 10)
  assert.equal(updatedJson.emergencyReserve.perGrant, 75)
  assert.equal(updatedJson.emergencyReserve.ttlMinutes, 240)
  assert.equal(updatedJson.privacy.printAbsoluteFigures, true)
})

test('reportHarnessForecast handles allowance rejection, codex ok/error, and unknown harness', async () => {
  resetMocks()
  assert.equal(await reportHarnessForecast('codex', '5000'), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Dollar allowance cannot be set for this harness/,
  )

  resetMocks()
  assert.equal(await reportHarnessForecast('codex', undefined), 0)
  assert.deepEqual(mockState.ledgerCalls, [{ harness: 'codex' }])
  assert.equal(mockState.logs[0]?.message, 'formatted-ledger-report')
  assert.match(
    mockState.logs[1]?.message ?? '',
    /A dollar forecast is unavailable/,
  )

  resetMocks()
  mockState.ledgerReport = {
    ...mockState.ledgerReport,
    codex: {
      buckets: [],
      checkedAt: '2026-11-29T00:00:00.000Z',
      error: 'failed',
      source: 'codex-api',
    },
  }
  assert.equal(await reportHarnessForecast('codex', undefined), 1)

  resetMocks()
  assert.equal(await reportHarnessForecast('unknown', undefined), 1)
})

test('buildClaudeSpendForecast handles invalid allowance, write failure, missing budget, and scan error', async () => {
  resetMocks()
  assert.equal(await buildClaudeSpendForecast({ allowance: 'not-a-number' }), 1)
  assert.match(mockState.logs[0]?.message ?? '', /Not a monthly allowance/)

  resetMocks()
  assert.equal(await buildClaudeSpendForecast({ allowance: '0' }), 1)

  resetMocks()
  mockState.budgetPaths = []
  assert.equal(await buildClaudeSpendForecast({ allowance: '5000' }), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Could not write the budget: no budget config path to write to/,
  )

  resetMocks()
  mockState.budgetPaths = [path.join(tempRoot, 'does-not-exist.json')]
  assert.equal(await buildClaudeSpendForecast({}), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /No monthly allowance is configured/,
  )

  resetMocks()
  mockState.scanError = new Error('transcript read error')
  assert.equal(await buildClaudeSpendForecast({}), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Could not build the forecast: transcript read error/,
  )
})

test('buildClaudeSpendForecast computes under and over projections and main dispatches by harness', async t => {
  resetMocks()
  const fixedNowMs = Date.UTC(2026, 10, 15, 12, 0, 0)
  t.mock.method(Date, 'now', () => fixedNowMs)

  const budgetFile = path.join(tempRoot, 'forecast-main-budget.json')
  mockState.budgetPaths = [budgetFile]
  mockState.pricingOverride = {
    services: {
      anthropic: {
        displayName: 'Anthropic',
        kind: 'api',
        models: {
          'claude-sonnet-4-5': { inputPerMtok: 10, outputPerMtok: 50 },
        },
        multipliers: { cacheRead: 0.1, cacheWrite5m: 1 },
        pricingSource: 'test',
        snapshot: '2026-11-01',
      },
    },
  }
  const scan = emptyUsageScan()
  scan.byModel.set('claude-sonnet-4-5', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1_000_000,
    output: 0,
    requests: 10,
  })
  // Prior month day excluded from month-to-date spentUsd, included in trailing burn window if close
  scan.byDay.set('2026-10-31', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1_000_000,
    output: 0,
    requests: 1,
  })
  scan.byDay.set('2026-11-12', {
    cacheRead: 0,
    cacheWrite: 0,
    input: 10_000_000,
    output: 0,
    requests: 5,
  })
  mockState.scanResult = scan

  // Under allowance via main() with --harness claude --allowance 5000
  mockState.scriptArgs = ['--harness', 'claude', '--allowance', '5000']
  assert.equal(await main(), 0)
  assert.ok(mockState.logs.some(l => l.level === 'success'))
  assert.ok(
    mockState.logs.some(
      l => l.level === 'group' && l.message === 'Spend forecast: November 2026',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && /Verdict\s+UNDER/.test(l.message),
    ),
  )
  assert.ok(mockState.logs.some(l => l.level === 'groupEnd'))

  // Over allowance using stretch fallback when ceiling is undefined
  resetMocks()
  mockState.pricingOverride = {
    services: {
      anthropic: {
        displayName: 'Anthropic',
        kind: 'api',
        models: {
          'claude-sonnet-4-5': { inputPerMtok: 10, outputPerMtok: 50 },
        },
        multipliers: { cacheRead: 0.1, cacheWrite5m: 1 },
        pricingSource: 'test',
        snapshot: '2026-11-01',
      },
    },
  }
  mockState.scanResult = scan
  mockState.readBudgetOverride = {
    ceiling: undefined,
    emergencyPerGrant: 50,
    emergencyReserve: 2,
    emergencyTtlMinutes: 120,
    printAbsoluteFigures: false,
    stretch: { daily: 3, monthly: 100 },
    target: { daily: 3, monthly: 90 },
    warnEveryPct: 5,
  }
  mockState.scriptArgs = ['--harness', 'claude']
  assert.equal(await main(), 2)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && /Verdict\s+OVER/.test(l.message),
    ),
  )

  // Non-claude dispatch via main()
  resetMocks()
  mockState.scriptArgs = ['--harness', 'codex']
  assert.equal(await main(), 0)
  assert.equal(SCRIPT_META.json, 'result')
})
