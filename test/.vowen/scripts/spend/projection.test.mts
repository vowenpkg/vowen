import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BURN_WINDOW_DAYS,
  TIGHT_FRACTION,
  burnRate,
  monthProgress,
  projectSpend,
  tiersForAllowance,
  utcDayKey,
  verdictFor,
} from '../../../../.vowen/scripts/spend/projection.mts'

const DAY_MS = 86_400_000

test('monthProgress computes UTC days elapsed, in month, and remaining', () => {
  // Leap-year February midday on Feb 15
  const febMid = Date.UTC(2024, 1, 15, 12, 0, 0)
  const feb = monthProgress(febMid)
  assert.equal(feb.monthStartMs, Date.UTC(2024, 1, 1))
  assert.equal(feb.daysInMonth, 29)
  assert.equal(feb.daysElapsed, 14.5)
  assert.equal(feb.daysRemaining, 14.5)

  // Month start boundary
  const aprStart = Date.UTC(2026, 3, 1, 0, 0, 0)
  const apr = monthProgress(aprStart)
  assert.equal(apr.daysInMonth, 30)
  assert.equal(apr.daysElapsed, 0)
  assert.equal(apr.daysRemaining, 30)
})

test('utcDayKey formats UTC YYYY-MM-DD', () => {
  assert.equal(utcDayKey(Date.UTC(2026, 10, 29, 23, 59, 59)), '2026-11-29')
  assert.equal(utcDayKey(Date.UTC(2026, 0, 1, 0, 0, 0)), '2026-01-01')
})

test('burnRate averages trailing windowDays excluding today and handles non-positive windows', () => {
  assert.equal(BURN_WINDOW_DAYS, 7)
  const nowMs = Date.UTC(2026, 4, 10, 15, 0, 0)
  const dailyUsd = new Map<string, number>([
    ['2026-05-10', 999], // today must be excluded
    ['2026-05-09', 14],
    ['2026-05-07', 21],
    ['2026-05-03', 7],
    ['2026-05-02', 500], // outside 7-day window
  ])

  assert.equal(burnRate(dailyUsd, nowMs), (14 + 21 + 7) / 7)
  assert.equal(burnRate(dailyUsd, nowMs, 2), (14 + 0) / 2)
  assert.equal(burnRate(dailyUsd, nowMs, 0), 0)
  assert.equal(burnRate(dailyUsd, nowMs, -3), 0)
})

test('verdictFor classifies over, tight, and under', () => {
  assert.equal(TIGHT_FRACTION, 0.95)
  assert.equal(verdictFor(10, 0), 'over')
  assert.equal(verdictFor(10, -5), 'over')
  assert.equal(verdictFor(101, 100), 'over')
  assert.equal(verdictFor(96, 100), 'tight')
  assert.equal(verdictFor(95, 100), 'under')
  assert.equal(verdictFor(50, 100), 'under')
})

test('projectSpend computes projections, headroom, requiredCut, and clamps sub-day remaining', () => {
  const nowMs = Date.UTC(2026, 4, 21, 0, 0, 0) // May has 31 days -> 11 days remaining
  const over = projectSpend({
    allowanceUsd: 1000,
    burnUsdPerDay: 100,
    nowMs,
    spentUsd: 300,
  })
  assert.equal(over.daysRemaining, 11)
  assert.equal(over.projectedUsd, 1400)
  assert.equal(over.remainingUsd, 700)
  assert.equal(over.overshootUsd, 400)
  assert.equal(over.headroomUsdPerDay, 700 / 11)
  assert.ok(Math.abs(over.requiredCut - (1 - 700 / 11 / 100)) < 1e-12)
  assert.equal(over.verdict, 'over')

  // Under budget with zero burn
  const under = projectSpend({
    allowanceUsd: 1000,
    burnUsdPerDay: 0,
    nowMs,
    spentUsd: 200,
  })
  assert.equal(under.requiredCut, 0)
  assert.equal(under.overshootUsd, 0)
  assert.equal(under.verdict, 'under')

  // Last hours of month (< 1 day remaining) uses denominator of 1 and clamps remainingUsd at 0
  const lastHour = Date.UTC(2026, 4, 31, 23, 0, 0)
  const late = projectSpend({
    allowanceUsd: 500,
    burnUsdPerDay: 10,
    nowMs: lastHour,
    spentUsd: 600,
  })
  assert.ok(late.daysRemaining < 1)
  assert.equal(late.remainingUsd, 0)
  assert.equal(late.headroomUsdPerDay, 0)
  assert.equal(late.requiredCut, 1)
  assert.equal(late.verdict, 'over')
})

test('tiersForAllowance derives target, stretch, and ceiling tiers', () => {
  assert.deepEqual(tiersForAllowance(1000, 30), {
    ceiling: { daily: Math.round(1000 / 30), monthly: 1000 },
    stretch: { daily: Math.round(950 / 30), monthly: 950 },
    target: { daily: Math.round(900 / 30), monthly: 900 },
  })

  // Guard against non-positive daysInMonth
  assert.deepEqual(tiersForAllowance(100, 0), {
    ceiling: { daily: 100, monthly: 100 },
    stretch: { daily: 95, monthly: 95 },
    target: { daily: 90, monthly: 90 },
  })
  assert.equal(DAY_MS, 86_400_000)
})
