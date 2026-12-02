import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_CAPACITY_TIMEOUT_MS,
  capacityRecord,
  compatibleCapacityMeasurements,
  medianCapacity,
  positiveCapacityValue,
  resolveCapacityBudget,
  validCapacityIdentity,
  validCapacityMeasurement,
  validCapacitySamples,
} from '../../../../../.vowen/scripts/test/runtime/budget.mts'
import type {
  CapacityIdentity,
  CapacityMeasurement,
} from '../../../../../.vowen/scripts/test/runtime/capacity.mts'

function makeIdentity(
  overrides: Partial<CapacityIdentity> = {},
): CapacityIdentity {
  return {
    hardware: '["host","darwin","arm64",["Apple M3"]]',
    runtime: '["v24.0.0","13.0",[]]',
    workload: 'abc123',
    workers: 4,
    ...overrides,
  }
}

function makeMeasurement(
  overrides: Partial<CapacityMeasurement> = {},
): CapacityMeasurement {
  return {
    identity: makeIdentity(),
    measuredAt: 1_700_000_000_000,
    sampleMs: 50,
    serial: [100, 110, 105],
    parallel: [300, 320, 310],
    ...overrides,
  }
}

test('capacityRecord returns shallow copy for objects and undefined otherwise', () => {
  assert.equal(capacityRecord(null), undefined)
  assert.equal(capacityRecord(undefined), undefined)
  assert.equal(capacityRecord('text'), undefined)
  assert.equal(capacityRecord(42), undefined)

  const original = { a: 1, b: 'two' }
  const copy = capacityRecord(original)
  assert.deepEqual(copy, original)
  assert.notEqual(copy, original)
})

test('positiveCapacityValue validates finite positive numbers', () => {
  assert.equal(positiveCapacityValue(1), true)
  assert.equal(positiveCapacityValue(0.25), true)
  assert.equal(positiveCapacityValue(0), false)
  assert.equal(positiveCapacityValue(-3), false)
  assert.equal(positiveCapacityValue(Number.NaN), false)
  assert.equal(positiveCapacityValue(Number.POSITIVE_INFINITY), false)
  assert.equal(positiveCapacityValue('10'), false)
  assert.equal(positiveCapacityValue(null), false)
})

test('validCapacityIdentity validates required strings and worker integer count', () => {
  assert.equal(validCapacityIdentity(null), false)
  assert.equal(validCapacityIdentity('bad'), false)
  assert.equal(validCapacityIdentity(makeIdentity()), true)
  assert.equal(validCapacityIdentity(makeIdentity({ hardware: '' })), false)
  assert.equal(validCapacityIdentity(makeIdentity({ runtime: '' })), false)
  assert.equal(validCapacityIdentity(makeIdentity({ workload: '' })), false)
  assert.equal(
    validCapacityIdentity({ ...makeIdentity(), hardware: 123 }),
    false,
  )
  assert.equal(validCapacityIdentity(makeIdentity({ workers: 0 })), false)
  assert.equal(validCapacityIdentity(makeIdentity({ workers: 1.5 })), false)
  assert.equal(
    validCapacityIdentity(
      makeIdentity({ workers: Number.MAX_SAFE_INTEGER + 1 }),
    ),
    false,
  )
})

test('validCapacitySamples requires 1 to 5 positive finite numbers', () => {
  assert.equal(validCapacitySamples('not-array'), false)
  assert.equal(validCapacitySamples([]), false)
  assert.equal(validCapacitySamples([1]), true)
  assert.equal(validCapacitySamples([1, 2, 3, 4, 5]), true)
  assert.equal(validCapacitySamples([1, 2, 3, 4, 5, 6]), false)
  assert.equal(validCapacitySamples([1, 0, 2]), false)
  assert.equal(validCapacitySamples([1, Number.NaN]), false)
})

test('validCapacityMeasurement validates structure, sample alignment, measuredAt, and sampleMs', () => {
  assert.equal(validCapacityMeasurement(null), false)
  assert.equal(
    validCapacityMeasurement(
      makeMeasurement({ identity: makeIdentity({ hardware: '' }) }),
    ),
    false,
  )
  assert.equal(
    validCapacityMeasurement(
      makeMeasurement({ serial: [1, 2], parallel: [1] }),
    ),
    false,
  )
  assert.equal(validCapacityMeasurement(makeMeasurement({ serial: [] })), false)
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ parallel: [] })),
    false,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ measuredAt: -1 })),
    false,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ measuredAt: Number.NaN })),
    false,
  )
  assert.equal(
    validCapacityMeasurement({ ...makeMeasurement(), measuredAt: '0' }),
    false,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ measuredAt: 0 })),
    true,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ sampleMs: 0 })),
    false,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ sampleMs: 251 })),
    false,
  )
  assert.equal(
    validCapacityMeasurement(makeMeasurement({ sampleMs: 250 })),
    true,
  )
  assert.equal(validCapacityMeasurement(makeMeasurement()), true)
})

test('compatibleCapacityMeasurements compares validity, identity key, and sampleMs', () => {
  const reference = makeMeasurement()
  const matching = makeMeasurement({
    measuredAt: reference.measuredAt + 10_000,
    identity: makeIdentity({ workers: 2 }),
  })
  assert.equal(compatibleCapacityMeasurements(reference, matching), true)

  assert.equal(
    compatibleCapacityMeasurements(makeMeasurement({ sampleMs: 0 }), matching),
    false,
  )
  assert.equal(
    compatibleCapacityMeasurements(reference, makeMeasurement({ sampleMs: 0 })),
    false,
  )
  assert.equal(
    compatibleCapacityMeasurements(
      reference,
      makeMeasurement({ identity: makeIdentity({ runtime: 'other' }) }),
    ),
    false,
  )
  assert.equal(
    compatibleCapacityMeasurements(
      reference,
      makeMeasurement({ sampleMs: 100 }),
    ),
    false,
  )
})

test('medianCapacity computes medians for odd and even sample arrays', () => {
  assert.equal(medianCapacity([42]), 42)
  assert.equal(medianCapacity([30, 10, 20]), 20)
  assert.equal(medianCapacity([40, 10, 30, 20]), 25)
})

test('resolveCapacityBudget validates baseMs range and handles CI, AC, unknown, and uncalibrated power states', () => {
  for (const badBase of [
    0,
    -10,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    MAX_CAPACITY_TIMEOUT_MS + 1,
  ]) {
    assert.throws(
      () =>
        resolveCapacityBudget({
          baseMs: badBase,
          isCI: false,
          power: { state: 'ac' },
        }),
      RangeError,
    )
  }

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: true,
      power: { state: 'battery' },
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'ci',
    },
  )

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'ac' },
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'ac',
    },
  )

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'unknown' },
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'unknown-power',
    },
  )

  const reference = makeMeasurement()
  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'battery', batteryPercent: 50 },
      reference,
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'uncalibrated',
    },
  )

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'battery' },
      current: reference,
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'uncalibrated',
    },
  )
})

test('resolveCapacityBudget handles incompatible calibration, overflow, clamped multiplier, and measured battery scaling', () => {
  const reference = makeMeasurement({
    serial: [100, 100, 100],
    parallel: [200, 200, 200],
  })

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'battery' },
      reference,
      current: makeMeasurement({ sampleMs: 100 }),
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'incompatible-calibration',
    },
  )

  const halfSpeedCurrent = makeMeasurement({
    serial: [50, 50, 50],
    parallel: [100, 100, 100],
  })
  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: MAX_CAPACITY_TIMEOUT_MS,
      isCI: false,
      power: { state: 'battery' },
      reference,
      current: halfSpeedCurrent,
    }),
    {
      refused: false,
      baseMs: MAX_CAPACITY_TIMEOUT_MS,
      effectiveMs: MAX_CAPACITY_TIMEOUT_MS,
      multiplier: 1,
      reason: 'incompatible-calibration',
    },
  )

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1000,
      isCI: false,
      power: { state: 'battery' },
      reference,
      current: makeMeasurement({
        serial: [200, 200, 200],
        parallel: [400, 400, 400],
      }),
    }),
    {
      refused: false,
      baseMs: 1000,
      effectiveMs: 1000,
      multiplier: 1,
      reason: 'measured-battery',
    },
  )

  assert.deepEqual(
    resolveCapacityBudget({
      baseMs: 1001,
      isCI: false,
      power: { state: 'battery' },
      reference,
      current: makeMeasurement({
        serial: [100, 100, 100],
        parallel: [80, 80, 80],
      }),
    }),
    {
      refused: false,
      baseMs: 1001,
      effectiveMs: Math.ceil(1001 * (200 / 80)),
      multiplier: 2.5,
      reason: 'measured-battery',
    },
  )
})
