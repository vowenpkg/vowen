import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_MAX_REGRESSION_PCT,
  assessBenchmarkRegression,
  compareBenchmarkRounds,
} from '../../../../.vowen/scripts/bench/comparison.mts'

test('compareBenchmarkRounds validates round arrays, IDs, costs, duplicates, and matching', () => {
  assert.throws(
    () => compareBenchmarkRounds([], [{ round: 1, cost: 10 }]),
    /Missing benchmark rounds\. Where: baseline/,
  )
  assert.throws(
    () => compareBenchmarkRounds([{ round: 1, cost: 10 }], []),
    /Missing benchmark rounds\. Where: candidate/,
  )

  for (const badRound of ['   ', '', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        compareBenchmarkRounds(
          [{ round: badRound, cost: 10 }],
          [{ round: 1, cost: 10 }],
        ),
      /Invalid benchmark measurement/,
    )
  }

  for (const badCost of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        compareBenchmarkRounds(
          [{ round: 'r1', cost: badCost }],
          [{ round: 'r1', cost: 10 }],
        ),
      /Invalid benchmark measurement/,
    )
  }

  assert.throws(
    () =>
      compareBenchmarkRounds(
        [
          { round: 'r1', cost: 10 },
          { round: 'r1', cost: 12 },
        ],
        [{ round: 'r1', cost: 10 }],
      ),
    /Duplicate benchmark round/,
  )

  assert.throws(
    () =>
      compareBenchmarkRounds(
        [{ round: 'r1', cost: 10 }],
        [
          { round: 'r1', cost: 10 },
          { round: 'r2', cost: 12 },
        ],
      ),
    /Unmatched benchmark rounds/,
  )

  assert.throws(
    () =>
      compareBenchmarkRounds(
        [{ round: 'r1', cost: 10 }],
        [{ round: 'r2', cost: 10 }],
      ),
    /Unmatched benchmark rounds/,
  )
})

test('compareBenchmarkRounds rejects unrepresentable relative change', () => {
  assert.throws(
    () =>
      compareBenchmarkRounds(
        [{ round: 1, cost: 1e-308 }],
        [{ round: 1, cost: Number.MAX_VALUE }],
      ),
    /Unrepresentable benchmark change/,
  )
})

test('compareBenchmarkRounds computes odd and even summaries including large-sum median overflow', () => {
  const oddResult = compareBenchmarkRounds(
    [
      { round: 'r1', cost: 100 },
      { round: 'r2', cost: 200 },
      { round: 'r3', cost: 400 },
    ],
    [
      { round: 'r1', cost: 50 },
      { round: 'r2', cost: 250 },
      { round: 'r3', cost: 400 },
    ],
  )
  assert.equal(oddResult.rounds.length, 3)
  assert.equal(oddResult.baseline.count, 3)
  assert.equal(oddResult.baseline.min, 100)
  assert.equal(oddResult.baseline.median, 200)
  assert.equal(oddResult.baseline.max, 400)
  assert.equal(oddResult.candidate.median, 250)
  assert.equal(oddResult.absoluteChange.min, -50)
  assert.equal(oddResult.absoluteChange.median, 0)
  assert.equal(oddResult.absoluteChange.max, 50)
  assert.equal(oddResult.relativeChange.min, -0.5)
  assert.equal(oddResult.relativeChange.median, 0)
  assert.equal(oddResult.relativeChange.max, 0.25)

  const evenResult = compareBenchmarkRounds(
    [
      { round: 1, cost: 10 },
      { round: 2, cost: 30 },
    ],
    [
      { round: 2, cost: 60 },
      { round: 1, cost: 20 },
    ],
  )
  assert.equal(evenResult.baseline.median, 20)
  assert.equal(evenResult.candidate.median, 40)
  assert.equal(evenResult.absoluteChange.median, 20)
  assert.equal(evenResult.relativeChange.median, 1)

  const hugeResult = compareBenchmarkRounds(
    [
      { round: 1, cost: 1e10 },
      { round: 2, cost: 1e10 },
    ],
    [
      { round: 1, cost: Number.MAX_VALUE },
      { round: 2, cost: Number.MAX_VALUE },
    ],
  )
  assert.equal(hugeResult.candidate.median, Number.MAX_VALUE)
})

test('assessBenchmarkRegression flags >3% slowdowns for investigation without forcing blind reverts', () => {
  assert.equal(DEFAULT_MAX_REGRESSION_PCT, 3)

  const improved = assessBenchmarkRegression(
    compareBenchmarkRounds(
      [
        { round: 1, cost: 100 },
        { round: 2, cost: 100 },
      ],
      [
        { round: 1, cost: 92 },
        { round: 2, cost: 94 },
      ],
    ),
  )
  assert.equal(improved.status, 'improvement')
  assert.equal(improved.exceedsThreshold, false)
  assert.equal(improved.medianDeltaPct, -7)

  const atBoundary = assessBenchmarkRegression(
    compareBenchmarkRounds(
      [{ round: 1, cost: 100 }],
      [{ round: 1, cost: 103 }],
    ),
  )
  assert.equal(atBoundary.status, 'within-budget')
  assert.equal(atBoundary.exceedsThreshold, false)
  assert.equal(atBoundary.medianDeltaPct, 3)

  const overThreshold = assessBenchmarkRegression(
    compareBenchmarkRounds(
      [{ round: 1, cost: 100 }],
      [{ round: 1, cost: 103.5 }],
    ),
  )
  assert.equal(overThreshold.status, 'investigate')
  assert.equal(overThreshold.exceedsThreshold, true)
  assert.equal(overThreshold.medianDeltaPct, 3.5)
  assert.match(overThreshold.recommendation, /salvage/i)

  const customCeiling = assessBenchmarkRegression(
    compareBenchmarkRounds(
      [{ round: 1, cost: 100 }],
      [{ round: 1, cost: 102 }],
    ),
    1,
  )
  assert.equal(customCeiling.status, 'investigate')
  assert.equal(customCeiling.maxRegressionPct, 1)

  assert.throws(
    () =>
      assessBenchmarkRegression(
        compareBenchmarkRounds(
          [{ round: 1, cost: 100 }],
          [{ round: 1, cost: 100 }],
        ),
        -1,
      ),
    /Invalid regression threshold/,
  )
  assert.throws(
    () =>
      assessBenchmarkRegression(
        compareBenchmarkRounds(
          [{ round: 1, cost: 100 }],
          [{ round: 1, cost: 100 }],
        ),
        Number.NaN,
      ),
    /Invalid regression threshold/,
  )
})
