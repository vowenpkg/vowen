import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildSavingsReport,
  formatSavingsReport,
  formatSavingsSummary,
  main,
} from '../../../../.vowen/scripts/ai/balancer-savings.mts'
import type { SavingsReport } from '../../../../.vowen/scripts/ai/balancer-savings.mts'
import type { UsageEntry } from '../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'
import { LEDGER_DIR_ENV } from '../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'
import { loadPricing } from '../../../../.vowen/scripts/estimate-ai-cost.mts'
import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/ai/balancer-savings.mts',
    import.meta.url,
  ),
)

const NOW = Date.parse('2026-09-01T12:00:00.000Z')
const IN_WINDOW_AT = '2026-08-25T12:00:00.000Z'

function makeEntry(overrides: Partial<UsageEntry> = {}): UsageEntry {
  return {
    at: IN_WINDOW_AT,
    attribution: 'dispatched-v1',
    cacheReadTokens: 100_000,
    cacheWriteTokens: 50_000,
    credential: 'vowen',
    inputTokens: 200_000,
    outputTokens: 20_000,
    provider: 'fireworks-ai',
    wireModel: 'fireworks-ai/accounts/fireworks/models/kimi-k2p6',
    ...overrides,
  }
}

function makePricing(
  overrides: Partial<PricingData['services']> = {},
): PricingData {
  const base = loadPricing()
  return {
    ...base,
    services: {
      ...base.services,
      ...overrides,
    },
  }
}

test('buildSavingsReport handles empty usage and default options', () => {
  const report = buildSavingsReport([])
  assert.equal(report.outcome, 'no-usage')
  assert.equal(report.actualRouteEstimateUsd, undefined)
  assert.equal(report.baselineEstimateUsd, undefined)
  assert.equal(report.savingsUsd, undefined)
  assert.equal(report.baselineLabel, 'anthropic/claude-opus-5')
  assert.deepEqual(report.coverage, {
    excludedRows: 0,
    excludedTokens: 0,
    includedRows: 0,
    includedTokens: 0,
    observedRows: 0,
    observedTokens: 0,
  })
  assert.deepEqual(report.exclusions, [])
  assert.deepEqual(report.priceSnapshots, [])
})

test('buildSavingsReport computes estimates, strips provider prefix, and sorts snapshots', () => {
  const pricing = loadPricing()
  const entries = [
    makeEntry({
      provider: 'fireworks-ai',
      wireModel: 'fireworks-ai/accounts/fireworks/models/kimi-k2p6',
    }),
    makeEntry({
      provider: 'fireworks-ai',
      wireModel: 'accounts/fireworks/models/kimi-k2p6',
    }),
    makeEntry({
      credential: 'client',
      provider: 'anthropic',
      wireModel: 'claude-haiku-4-5',
    }),
  ]
  const report = buildSavingsReport(entries, { now: NOW, pricing })
  assert.equal(report.outcome, 'estimated')
  assert.equal(report.coverage.observedRows, 3)
  assert.equal(report.coverage.includedRows, 3)
  assert.equal(report.coverage.excludedRows, 0)
  assert.equal(report.coverage.includedTokens, 3 * 370_000)
  assert.ok(report.actualRouteEstimateUsd !== undefined)
  assert.ok(report.baselineEstimateUsd !== undefined)
  assert.ok(report.savingsUsd !== undefined && report.savingsUsd > 0)
  assert.deepEqual(
    report.priceSnapshots.map(s => s.provider),
    ['anthropic', 'fireworks'],
  )
})

test('buildSavingsReport classifies all exclusion reasons and invalid rows', () => {
  const entries: UsageEntry[] = [
    null as unknown as UsageEntry,
    {
      at: IN_WINDOW_AT,
      provider: 123,
      wireModel: null,
    } as unknown as UsageEntry,
    makeEntry({ provider: '' }),
    makeEntry({ inputTokens: -1 }),
    makeEntry({
      inputTokens: Number.MAX_SAFE_INTEGER,
      outputTokens: 1,
    }),
    makeEntry({ at: 'not-a-timestamp' }),
    makeEntry({ at: '2026-09-02T00:00:00.000Z' }),
    makeEntry({ at: '2026-07-01T00:00:00.000Z' }),
    makeEntry({ attribution: 'typed-judgment-v1' }),
    makeEntry({ provider: 'jev', wireModel: 'some-model' }),
    makeEntry({ provider: 'typesafe-gate', wireModel: 'some-model' }),
    makeEntry({ provider: 'fireworks-ai', wireModel: 'jev' }),
    makeEntry({ provider: 'fireworks-ai', wireModel: 'jev-judge' }),
    makeEntry({ provider: 'fireworks-ai', wireModel: 'jev/judge' }),
    makeEntry({ provider: 'synthetic', wireModel: 'hf:Qwen/Qwen3.6-27B' }),
    makeEntry({ provider: 'synthetic', wireModel: 'hf:Qwen/Qwen3.6-27B' }),
    makeEntry({ provider: 'fireworks-ai', wireModel: 'nonexistent-model' }),
  ]

  const report = buildSavingsReport(entries, { now: NOW })
  assert.equal(report.outcome, 'unavailable')
  assert.equal(report.coverage.observedRows, entries.length)
  assert.equal(report.coverage.includedRows, 0)
  assert.equal(report.coverage.excludedRows, entries.length)

  const reasons = new Map<string, number>()
  for (const item of report.exclusions) {
    reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + item.rows)
  }
  assert.equal(reasons.get('invalid-row'), 6)
  assert.equal(reasons.get('future-timestamp'), 1)
  assert.equal(reasons.get('outside-window'), 1)
  assert.equal(reasons.get('legacy-attribution'), 1)
  assert.equal(reasons.get('jev-judgment'), 5)
  assert.equal(reasons.get('plan-billed'), 2)
  assert.equal(reasons.get('unpriced-route'), 1)
})

test('buildSavingsReport handles missing baseline, invalid pricing fields, and float overflow', () => {
  const noDefaultPricing = makePricing({
    anthropic: {
      ...loadPricing().services['anthropic']!,
      defaultModel: undefined,
    },
  })
  const noDefaultReport = buildSavingsReport([makeEntry()], {
    now: NOW,
    pricing: noDefaultPricing,
  })
  assert.equal(noDefaultReport.baselineLabel, 'anthropic/default unavailable')
  assert.equal(noDefaultReport.exclusions[0]?.reason, 'unpriced-baseline')

  const unpricedBaselinePricing = makePricing({
    anthropic: {
      ...loadPricing().services['anthropic']!,
      defaultModel: 'claude-opus-5',
      models: {
        'claude-opus-5': {
          inputPerMtok: -1,
          outputPerMtok: 25,
        },
      },
    },
  })
  const unpricedBaselineReport = buildSavingsReport([makeEntry()], {
    now: NOW,
    pricing: unpricedBaselinePricing,
  })
  assert.equal(
    unpricedBaselineReport.exclusions[0]?.reason,
    'unpriced-baseline',
  )

  const badRoutePricing = makePricing({
    fireworks: {
      displayName: 'Fireworks',
      kind: 'metered',
      pricingSource: 'https://example.invalid',
      snapshot: '2026-08-01',
      multipliers: { cacheRead: -0.5 },
      models: {
        'bad-cached-price': {
          cachedInputPerMtok: -1,
          inputPerMtok: 1,
          outputPerMtok: 2,
        },
        'bad-cache-mult': {
          inputPerMtok: 1,
          outputPerMtok: 2,
        },
      },
    },
    overflow: {
      displayName: 'Overflow',
      kind: 'metered',
      pricingSource: 'https://example.invalid',
      snapshot: '2026-08-01',
      models: {
        'overflow-price': {
          inputPerMtok: 1e308,
          outputPerMtok: 1,
        },
      },
    },
  })
  const badRouteReport = buildSavingsReport(
    [
      makeEntry({ wireModel: 'bad-cached-price' }),
      makeEntry({ wireModel: 'bad-cache-mult' }),
      makeEntry({
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 1_000_000_000,
        outputTokens: 0,
        provider: 'overflow',
        wireModel: 'overflow-price',
      }),
    ],
    { now: NOW, pricing: badRoutePricing },
  )
  assert.equal(badRouteReport.outcome, 'unavailable')
  assert.equal(badRouteReport.exclusions.length, 3)
  assert.ok(
    badRouteReport.exclusions.every(item => item.reason === 'unpriced-route'),
  )
})

test('formatSavingsSummary and formatSavingsReport format all outcomes and negative savings', () => {
  const noUsage = buildSavingsReport([], { now: NOW })
  assert.match(formatSavingsSummary(noUsage), /no recorded usage\./)
  assert.equal(formatSavingsReport(noUsage), formatSavingsSummary(noUsage))

  const unavailable = buildSavingsReport(
    [makeEntry({ provider: 'synthetic', wireModel: 'hf:Qwen/Qwen3.6-27B' })],
    { now: NOW },
  )
  assert.match(
    formatSavingsSummary(unavailable),
    /unavailable; 0 of 1 rows are comparable\./,
  )
  const unavailableText = formatSavingsReport(unavailable)
  assert.match(unavailableText, /Coverage: 0\/1 rows/)
  assert.match(
    unavailableText,
    /Excluded: synthetic\/hf:Qwen\/Qwen3\.6-27B, 1 row\(s\), plan-billed\./,
  )

  const estimatedPositive = buildSavingsReport([makeEntry()], { now: NOW })
  const estimatedPositiveText = formatSavingsReport(estimatedPositive)
  assert.match(estimatedPositiveText, /estimated savings against/)
  assert.match(estimatedPositiveText, /Current-price estimates: routed \$/)
  assert.match(estimatedPositiveText, /Price snapshots: anthropic /)

  const expensiveRoutePricing = makePricing({
    fireworks: {
      displayName: 'Fireworks',
      kind: 'metered',
      pricingSource: 'https://example.invalid',
      snapshot: '2026-08-01',
      models: {
        'ultra-expensive': {
          inputPerMtok: 100,
          outputPerMtok: 200,
        },
      },
    },
  })
  const negativeSavings = buildSavingsReport(
    [makeEntry({ wireModel: 'ultra-expensive' })],
    { now: NOW, pricing: expensiveRoutePricing },
  )
  assert.match(
    formatSavingsSummary(negativeSavings),
    /estimated additional cost against/,
  )

  const syntheticNegativeReport: SavingsReport = {
    ...estimatedPositive,
    actualRouteEstimateUsd: -1.5,
    baselineEstimateUsd: -2.5,
    savingsUsd: -1,
  }
  const formattedNegative = formatSavingsReport(syntheticNegativeReport)
  assert.match(formattedNegative, /routed -\$1\.50; baseline -\$2\.50/)
})

test('main reads ledger entries from AI_BALANCER_LEDGER_DIR and writes text or JSON', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-savings-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const savedEnv = process.env[LEDGER_DIR_ENV]
  const savedArgv = process.argv
  t.after(() => {
    if (savedEnv === undefined) {
      delete process.env[LEDGER_DIR_ENV]
    } else {
      process.env[LEDGER_DIR_ENV] = savedEnv
    }
    process.argv = savedArgv
  })

  const recentAt = new Date().toISOString()
  writeFileSync(
    path.join(dir, 'usage-2026-11.jsonl'),
    `${JSON.stringify(makeEntry({ at: recentAt }))}\n`,
  )
  process.env[LEDGER_DIR_ENV] = dir

  const logger = getDefaultLogger()
  const written: string[] = []
  const writeMock = mock.method(logger, 'write', (text: string) => {
    written.push(text)
    return logger
  })
  t.after(() => writeMock.mock.restore())

  process.argv = ['node', 'balancer-savings.mts']
  await main()
  assert.equal(written.length, 1)
  assert.match(written[0]!, /AI balancer 30-day/)

  written.length = 0
  process.argv = ['node', 'balancer-savings.mts', '--json']
  await main()
  assert.equal(written.length, 1)
  const parsed = JSON.parse(written[0]!) as SavingsReport
  assert.equal(parsed.outcome, 'estimated')
  assert.equal(parsed.coverage.includedRows, 1)
})

test('CLI entrypoint executes main via runMain with isolated ledger dir', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-savings-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const res = spawnSync(process.execPath, [scriptPath, '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      [LEDGER_DIR_ENV]: dir,
    },
  })
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as SavingsReport
  assert.equal(parsed.outcome, 'no-usage')
})
