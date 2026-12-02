import assert from 'node:assert/strict'
import test from 'node:test'

import {
  capacityRecord,
  MAX_CAPACITY_TIMEOUT_MS,
  medianCapacity,
  positiveCapacityValue,
  resolveCapacityBudget,
  validCapacityMeasurement,
  validCapacityIdentity,
  validCapacitySamples,
} from '../../../.vowen/scripts/test/runtime/budget.mts'
import type { CapacityMeasurement } from '../../../.vowen/scripts/test/runtime/capacity.mts'

const identity = {
  hardware: 'host',
  runtime: 'node',
  workload: 'workload',
  workers: 2,
}

function measurement(
  serial: number[] = [10, 10, 10],
  parallel: number[] = [20, 20, 20],
): CapacityMeasurement {
  return { identity, measuredAt: 1, sampleMs: 50, serial, parallel }
}

test('capacity budget validation helpers cover input shapes and medians', () => {
  assert.equal(capacityRecord(null), undefined)
  assert.deepEqual(capacityRecord({ value: 1 }), { value: 1 })
  assert.equal(positiveCapacityValue(1), true)
  assert.equal(positiveCapacityValue(Infinity), false)
  assert.equal(validCapacityIdentity(identity), true)
  assert.equal(validCapacityIdentity({ ...identity, workers: 0 }), false)
  assert.equal(validCapacitySamples([1, 2]), true)
  assert.equal(validCapacitySamples([0]), false)
  assert.equal(medianCapacity([3, 1, 2]), 2)
  assert.equal(medianCapacity([1, 3]), 2)
})

test('capacity budget accepts valid calibration measurements only', () => {
  assert.equal(validCapacityMeasurement(measurement()), true)
  assert.equal(validCapacityMeasurement(null), false)
  assert.equal(
    validCapacityMeasurement({ ...measurement(), serial: [] }),
    false,
  )
  assert.equal(
    validCapacityMeasurement({ ...measurement(), sampleMs: 251 }),
    false,
  )
})

test('capacity budget validates timeout bounds', () => {
  for (const baseMs of [0, -1, NaN, Infinity, MAX_CAPACITY_TIMEOUT_MS + 1]) {
    assert.throws(
      () =>
        resolveCapacityBudget({
          baseMs,
          isCI: false,
          power: { state: 'unknown' },
        }),
      RangeError,
    )
  }
})

test('CI, AC, and unknown power keep the configured timeout unchanged', () => {
  const cases = [
    { isCI: true, power: { state: 'unknown' as const }, reason: 'ci' },
    { isCI: false, power: { state: 'ac' as const }, reason: 'ac' },
    {
      isCI: false,
      power: { state: 'unknown' as const },
      reason: 'unknown-power',
    },
  ] as const
  for (const scenario of cases) {
    const result = resolveCapacityBudget({
      baseMs: 100,
      isCI: scenario.isCI,
      power: scenario.power,
    })
    assert.equal(result.reason, scenario.reason)
    assert.equal(result.effectiveMs, 100)
    assert.equal(result.refused, false)
  }
})

test('battery capacity calibration scales timeout without refusing any charge level', () => {
  const reference = measurement([20, 22, 24], [40, 44, 48])
  const current = measurement([10, 11, 12], [20, 22, 24])
  for (const batteryPercent of [0, 4, 5, 100]) {
    const result = resolveCapacityBudget({
      baseMs: 100,
      isCI: false,
      power: { state: 'battery', batteryPercent },
      reference,
      current,
    })
    assert.equal(result.reason, 'measured-battery')
    assert.equal(result.multiplier, 2)
    assert.equal(result.effectiveMs, 200)
    assert.equal(result.refused, false)
  }
})

test('incompatible calibration does not change timeout', () => {
  const result = resolveCapacityBudget({
    baseMs: 100,
    isCI: false,
    power: { state: 'battery', batteryPercent: 50 },
    reference: measurement(),
    current: { ...measurement(), sampleMs: 49 },
  })
  assert.equal(result.reason, 'incompatible-calibration')
  assert.equal(result.effectiveMs, 100)
})
