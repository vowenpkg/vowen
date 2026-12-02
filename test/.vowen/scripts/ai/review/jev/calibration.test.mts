import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  calibrationBrierScore,
  calibrationExpectedError,
  calibrationRatio,
  calibrationWilsonLowerBound,
  reviewCalibrationMetrics,
} from '../../../../../../.vowen/scripts/ai/review/jev/calibration.mts'

describe('calibrationRatio', () => {
  it('returns zero when denominator is zero and divides otherwise', () => {
    assert.equal(calibrationRatio(5, 0), 0)
    assert.equal(calibrationRatio(3, 6), 0.5)
  })
})

describe('calibrationBrierScore', () => {
  it('returns zero for empty observations and computes mean squared error', () => {
    assert.equal(calibrationBrierScore([]), 0)
    const score = calibrationBrierScore([
      { actual: true, probability: 0.8 },
      { actual: false, probability: 0.2 },
    ])
    assert.ok(Math.abs(score - 0.04) < 1e-12)
  })
})

describe('calibrationExpectedError', () => {
  it('throws TypeError for invalid bin counts', () => {
    assert.throws(
      () => calibrationExpectedError([], { binCount: 0 }),
      TypeError,
    )
    assert.throws(
      () => calibrationExpectedError([], { binCount: 1.5 }),
      TypeError,
    )
  })

  it('computes expected calibration error across populated bins including p=1', () => {
    assert.equal(calibrationExpectedError([]), 0)
    const ece = calibrationExpectedError(
      [
        { actual: true, probability: 1.0 },
        { actual: false, probability: 0.0 },
        { actual: true, probability: 0.75 },
      ],
      { binCount: 4 },
    )
    assert.ok(Math.abs(ece - (1 / 3) * 0.25) < 1e-12)
  })
})

describe('calibrationWilsonLowerBound', () => {
  it('returns zero for zero samples and computes lower bound for positive samples', () => {
    assert.equal(calibrationWilsonLowerBound(0, 0), 0)
    const bound = calibrationWilsonLowerBound(8, 10)
    assert.ok(bound > 0.45 && bound < 0.8)
  })
})

describe('reviewCalibrationMetrics', () => {
  it('computes precision, recall, false positive rate, and agreement', () => {
    assert.deepEqual(reviewCalibrationMetrics([]), {
      agreement: 0,
      agreementSamples: 0,
      falsePositiveRate: 0,
      precision: 0,
      recall: 0,
    })

    const metrics = reviewCalibrationMetrics([
      { actual: true, predicted: true, repeated: true },
      { actual: false, predicted: true, repeated: false },
      { actual: true, predicted: false },
      { actual: false, predicted: false, repeated: true },
    ])
    assert.deepEqual(metrics, {
      agreement: 2 / 3,
      agreementSamples: 3,
      falsePositiveRate: 0.5,
      precision: 0.5,
      recall: 0.5,
    })
  })
})
