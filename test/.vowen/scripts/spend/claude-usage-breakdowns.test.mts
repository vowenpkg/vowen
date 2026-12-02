import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  CacheMultipliers,
  ModelRate,
  ModelSpeedTotals,
  UsageScan,
  UsageTotals,
} from '../../../../.vowen/scripts/spend/claude-usage.mts'
import {
  billableTokens,
  blendedRatePerToken,
  costAtBaseRate,
  dayRows,
  projectRows,
  rankRows,
  renderByDay,
  renderByProject,
  renderBySpeed,
  renderDedup,
  speedRows,
} from '../../../../.vowen/scripts/spend/claude-usage-breakdowns.mts'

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

function makeScan(overrides: Partial<UsageScan> = {}): UsageScan {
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
    totals: makeTotals(),
    ...overrides,
  }
}

const MULTIPLIERS: CacheMultipliers = {
  cacheRead: 0.1,
  cacheWrite1h: 2,
  cacheWrite5m: 1.25,
}

const MODELS: Record<string, ModelRate> = {
  'claude-opus': { inputPerMtok: 15, outputPerMtok: 75 },
  'claude-sonnet': { inputPerMtok: 3, outputPerMtok: 15 },
}

test('costAtBaseRate and billableTokens compute token counts and base USD', () => {
  const totals = makeTotals({
    cacheRead: 500_000,
    cacheWrite: 300_000,
    cacheWrite1h: 100_000,
    input: 200_000,
    output: 100_000,
    requests: 4,
  })
  assert.equal(billableTokens(totals), 1_100_000)

  // input: 0.2 * 15 = 3.0
  // cacheWrite: 0.2 * 15 * 1.25 + 0.1 * 15 * 2 = 3.75 + 3.0 = 6.75
  // cacheRead: 0.5 * 15 * 0.1 = 0.75
  // output: 0.1 * 75 = 7.5
  // total = 18.0
  assert.equal(costAtBaseRate(totals, MODELS['claude-opus'], MULTIPLIERS), 18)
  assert.equal(costAtBaseRate(totals, undefined, MULTIPLIERS), 0)
  assert.equal(costAtBaseRate(totals, { inputPerMtok: 10 }, MULTIPLIERS), 0)
})

test('blendedRatePerToken averages cost across priced models and returns 0 when empty', () => {
  const emptyScan = makeScan()
  assert.equal(blendedRatePerToken(emptyScan, MODELS, MULTIPLIERS), 0)

  const zeroTokenScan = makeScan({
    byModel: new Map([['claude-opus', makeTotals({ requests: 1 })]]),
  })
  assert.equal(blendedRatePerToken(zeroTokenScan, MODELS, MULTIPLIERS), 0)

  const scan = makeScan({
    byModel: new Map([
      ['claude-opus', makeTotals({ input: 1_000_000 })], // $15 / 1M
      ['claude-sonnet', makeTotals({ input: 1_000_000 })], // $3 / 1M
      ['unknown-model', makeTotals({ input: 1_000_000 })], // $0 / 1M
    ]),
  })
  // Total $18 across 3M tokens => $6 per 1M tokens => 0.000006
  assert.equal(blendedRatePerToken(scan, MODELS, MULTIPLIERS), 18 / 3_000_000)
})

test('rankRows sorts descending without mutating input and summarizes tail past top', () => {
  const rows = [
    { label: 'small', share: 0.1, usd: 10 },
    { label: 'big', share: 0.6, usd: 60 },
    { label: 'mid', share: 0.3, usd: 30 },
  ]
  const snapshot = rows.map(r => ({ ...r }))

  const all = rankRows(rows, 3)
  assert.deepEqual(rows, snapshot)
  assert.deepEqual(
    all.map(r => r.label),
    ['big', 'mid', 'small'],
  )

  const capped = rankRows(rows, 1)
  assert.equal(capped.length, 2)
  assert.deepEqual(capped[0], { label: 'big', share: 0.6, usd: 60 })
  assert.equal(capped[1]?.label, '(2 more)')
  assert.ok(Math.abs((capped[1]?.share ?? 0) - 0.4) < 1e-12)
  assert.equal(capped[1]?.usd, 40)
})

test('projectRows attributes cost at blended rate and handles zero-total scans', () => {
  const zeroScan = makeScan({
    byProject: new Map([['proj-a', makeTotals({ input: 100 })]]),
  })
  assert.deepEqual(projectRows(zeroScan, MODELS, MULTIPLIERS), [
    { label: 'proj-a', share: 0, usd: 0 },
  ])

  const scan = makeScan({
    byModel: new Map([['claude-sonnet', makeTotals({ input: 1_000_000 })]]),
    byProject: new Map([
      ['proj-a', makeTotals({ input: 750_000 })],
      ['proj-b', makeTotals({ input: 250_000 })],
    ]),
  })
  const rows = projectRows(scan, MODELS, MULTIPLIERS)
  assert.deepEqual(rows, [
    { label: 'proj-a', share: 0.75, usd: 2.25 },
    { label: 'proj-b', share: 0.25, usd: 0.75 },
  ])
})

test('dayRows sorts chronologically and skips missing day buckets', () => {
  const byDay = new Map<string, UsageTotals>([
    ['2026-11-03', makeTotals({ input: 500_000, requests: 2 })],
    ['2026-11-01', makeTotals({ input: 1_000_000, requests: 5 })],
    ['2026-11-02', undefined as unknown as UsageTotals],
  ])
  const scan = makeScan({
    byDay,
    byModel: new Map([['claude-sonnet', makeTotals({ input: 1_000_000 })]]),
  })
  assert.deepEqual(dayRows(scan, MODELS, MULTIPLIERS), [
    { day: '2026-11-01', requests: 5, usd: 3 },
    { day: '2026-11-03', requests: 2, usd: 1.5 },
  ])
})

test('speedRows aggregates by speed and applies fast multiplier band', () => {
  const byModelSpeed = new Map<string, ModelSpeedTotals>([
    [
      'claude-opus|standard',
      {
        ...makeTotals({ input: 1_000_000, requests: 3 }),
        model: 'claude-opus',
        speed: 'standard',
      },
    ],
    [
      'claude-sonnet|standard',
      {
        ...makeTotals({ input: 1_000_000, requests: 2 }),
        model: 'claude-sonnet',
        speed: 'standard',
      },
    ],
    [
      'claude-opus|fast',
      {
        ...makeTotals({ input: 1_000_000, requests: 4 }),
        model: 'claude-opus',
        speed: 'fast',
      },
    ],
    [
      'claude-sonnet|unset',
      {
        ...makeTotals({ input: 1_000_000, requests: 1 }),
        model: 'claude-sonnet',
        speed: 'unset',
      },
    ],
  ])
  const scan = makeScan({ byModelSpeed })
  assert.deepEqual(speedRows(scan, MODELS, MULTIPLIERS), [
    { high: 18, low: 18, requests: 5, speed: 'standard' },
    { high: 30, low: 15, requests: 4, speed: 'fast' },
    { high: 3, low: 3, requests: 1, speed: 'unset' },
  ])
})

test('renderByProject formats shares by default and dollars when showAbsolute is true', () => {
  const longName = 'project-with-a-very-long-name-exceeding-38-chars'
  const scan = makeScan({
    byModel: new Map([['claude-opus', makeTotals({ input: 100_000_000 })]]),
    byProject: new Map([
      [longName, makeTotals({ input: 80_000_000 })],
      ['alpha', makeTotals({ input: 15_000_000 })],
      ['beta', makeTotals({ input: 5_000_000 })],
    ]),
  })

  const sharesOnly = renderByProject(scan, MODELS, MULTIPLIERS)
  assert.equal(sharesOnly[0], 'by project (base rate, 3 project(s)):')
  assert.equal(sharesOnly.length, 4)
  assert.ok(sharesOnly[1]?.includes(longName.slice(0, 38)))
  assert.ok(!sharesOnly[1]?.includes(longName))
  assert.ok(sharesOnly[1]?.endsWith(' 80.0%'))
  assert.ok(!sharesOnly.join('\n').includes('$'))

  const withDollars = renderByProject(scan, MODELS, MULTIPLIERS, {
    showAbsolute: true,
    top: 1,
  })
  assert.equal(withDollars.length, 3)
  assert.ok(withDollars[1]?.includes('$1,200'))
  assert.ok(withDollars[1]?.endsWith(' 80.0%'))
  assert.ok(withDollars[2]?.includes('(2 more)'))
  assert.ok(withDollars[2]?.includes('$300'))
  assert.ok(withDollars[2]?.endsWith(' 20.0%'))
})

test('renderByDay formats daily rows with and without dollar amounts', () => {
  const scan = makeScan({
    byDay: new Map([
      ['2026-11-02', makeTotals({ input: 1_000_000, requests: 12 })],
      ['2026-11-01', makeTotals({ input: 2_000_000, requests: 25 })],
    ]),
    byModel: new Map([['claude-opus', makeTotals({ input: 3_000_000 })]]),
  })

  assert.deepEqual(renderByDay(scan, MODELS, MULTIPLIERS), [
    'by day (base rate, 2 day(s)):',
    '  2026-11-01          25 requests',
    '  2026-11-02          12 requests',
  ])

  assert.deepEqual(
    renderByDay(scan, MODELS, MULTIPLIERS, { showAbsolute: true }),
    [
      'by day (base rate, 2 day(s)):',
      '  2026-11-01         $30        25 requests',
      '  2026-11-02         $15        12 requests',
    ],
  )
})

test('renderBySpeed formats point and band values based on showAbsolute', () => {
  const scan = makeScan({
    byModelSpeed: new Map([
      [
        'claude-opus|standard',
        {
          ...makeTotals({ input: 1_000_000, requests: 2 }),
          model: 'claude-opus',
          speed: 'standard',
        },
      ],
      [
        'claude-opus|fast',
        {
          ...makeTotals({ input: 1_000_000, requests: 4 }),
          model: 'claude-opus',
          speed: 'fast',
        },
      ],
    ]),
  })

  assert.deepEqual(renderBySpeed(scan, MODELS, MULTIPLIERS), [
    'by speed (fast priced as a band, floor to list):',
    '  standard              2 requests',
    '  fast                  4 requests',
  ])

  assert.deepEqual(
    renderBySpeed(scan, MODELS, MULTIPLIERS, { showAbsolute: true }),
    [
      'by speed (fast priced as a band, floor to list):',
      '  standard                        $15         2 requests',
      '  fast                      $15 - $30         4 requests',
    ],
  )
})

test('renderDedup formats dedup counters and handles zero recordsSeen', () => {
  assert.deepEqual(renderDedup(makeScan()), [
    'dedup (message.id + requestId identifies one billed request):',
    '  records seen                    0',
    '  duplicates dropped              0  (0.0%)',
    '  keyless records                 0  must be 0, else totals OVER-state',
    '  split across requests           0  must be 0, else totals UNDER-state',
  ])

  const populated = makeScan({
    dedup: {
      duplicatesDropped: 50,
      keylessRecords: 1,
      multiRequestMessageIds: 2,
      recordsSeen: 200,
    },
  })
  assert.deepEqual(renderDedup(populated), [
    'dedup (message.id + requestId identifies one billed request):',
    '  records seen                  200',
    '  duplicates dropped             50  (25.0%)',
    '  keyless records                 1  must be 0, else totals OVER-state',
    '  split across requests           2  must be 0, else totals UNDER-state',
  ])
})
