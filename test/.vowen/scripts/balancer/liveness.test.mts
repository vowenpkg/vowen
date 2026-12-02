import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEGRADED_FLOOR_MS,
  DEGRADED_MULTIPLE,
  DEGRADED_STREAK,
  isLatencyBreach,
  judgeLiveness,
  livenessReason,
  needsRestart,
  requiresPortRetire,
  SERVE_BUDGET_MS,
} from '../../../../.vowen/scripts/balancer/liveness.mts'

test('exports expected threshold constants', () => {
  assert.equal(DEGRADED_MULTIPLE, 20)
  assert.equal(DEGRADED_FLOOR_MS, 1000)
  assert.equal(DEGRADED_STREAK, 3)
  assert.equal(SERVE_BUDGET_MS, 10_000)
})

test('isLatencyBreach enforces number checks, positive baseline, multiple, and floor', () => {
  assert.equal(isLatencyBreach(undefined, 50), false)
  assert.equal(isLatencyBreach(1500, undefined), false)
  assert.equal(isLatencyBreach(1500, 0), false)
  assert.equal(isLatencyBreach(1500, -10), false)
  // Small baseline: 500 > 5 * 20 = 100, but below DEGRADED_FLOOR_MS (1000)
  assert.equal(isLatencyBreach(500, 5), false)
  // Above floor, but not over baseline * DEGRADED_MULTIPLE
  assert.equal(isLatencyBreach(1000, 50), false)
  assert.equal(isLatencyBreach(1500, 100), false)
  // Both multiple and floor exceeded
  assert.equal(isLatencyBreach(1001, 50), true)
  assert.equal(isLatencyBreach(6300, 50), true)
})

test('judgeLiveness distinguishes down, stalled, degraded, and serving', () => {
  assert.equal(judgeLiveness({ healthOk: false, served: false }), 'down')
  assert.equal(judgeLiveness({ healthOk: false, served: true }), 'down')
  assert.equal(judgeLiveness({ healthOk: true, served: false }), 'stalled')

  // Healthy serve
  assert.equal(
    judgeLiveness({
      baselineMs: 50,
      breachStreak: 0,
      healthOk: true,
      serveMs: 60,
      served: true,
    }),
    'serving',
  )

  // Breaching serve below streak threshold or without breachStreak
  assert.equal(
    judgeLiveness({
      baselineMs: 50,
      healthOk: true,
      serveMs: 2500,
      served: true,
    }),
    'serving',
  )
  assert.equal(
    judgeLiveness({
      baselineMs: 50,
      breachStreak: DEGRADED_STREAK - 1,
      healthOk: true,
      serveMs: 2500,
      served: true,
    }),
    'serving',
  )

  // Breaching serve at or above streak threshold
  assert.equal(
    judgeLiveness({
      baselineMs: 50,
      breachStreak: DEGRADED_STREAK,
      healthOk: true,
      serveMs: 2500,
      served: true,
    }),
    'degraded',
  )
})

test('needsRestart, requiresPortRetire, and livenessReason cover all states', () => {
  assert.equal(needsRestart('serving'), false)
  assert.equal(needsRestart('down'), true)
  assert.equal(needsRestart('stalled'), true)
  assert.equal(needsRestart('degraded'), true)

  assert.equal(requiresPortRetire('serving'), false)
  assert.equal(requiresPortRetire('down'), false)
  assert.equal(requiresPortRetire('stalled'), true)
  assert.equal(requiresPortRetire('degraded'), true)

  assert.equal(livenessReason('serving'), undefined)
  assert.equal(
    livenessReason('stalled'),
    'the balancer answers /health but did not serve a request; it is stalled, not dead',
  )
  assert.equal(
    livenessReason('degraded'),
    'the balancer serves, but 3+ requests running over 20x its own baseline; slow, not hung',
  )
  assert.equal(
    livenessReason('down'),
    'the balancer is not answering on its port',
  )
})
