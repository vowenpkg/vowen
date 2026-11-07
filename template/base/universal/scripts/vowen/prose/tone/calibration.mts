import crypto from 'node:crypto'

import {
  calibrationBrierScore,
  calibrationExpectedError,
  calibrationRatio,
  calibrationWilsonLowerBound,
} from '../../ai/review/jev/calibration.mts'
import { TONE_CATALOG_VERSION } from './catalog.mts'

import type {
  ToneCalibrationEvidence,
  ToneCalibrationObservation,
  ToneCalibrationReceipt,
  ToneSurface,
} from './types.mts'

export interface ToneCalibrationMetrics {
  readonly abstention: number
  readonly brierScore: number
  readonly calibrationError: number
  readonly lowerConfidenceBound: number
  readonly precision: number
  readonly recall: number
  readonly samples: number
}

export function calibratedForAdvisory(input: {
  readonly lowerConfidenceBound: number
  readonly precision: number
  readonly samples: number
}): boolean {
  return (
    input.samples >= 30 &&
    input.precision >= 0.95 &&
    input.lowerConfidenceBound >= 0.9
  )
}

export function measureToneCalibration(
  observations: readonly ToneCalibrationObservation[],
): ToneCalibrationMetrics {
  let abstained = 0
  let falsePositive = 0
  let truePositive = 0
  let positive = 0
  for (let index = 0, { length } = observations; index < length; index += 1) {
    const observation = observations[index]!
    if (observation.predicted === 'abstain') {
      abstained += 1
    }
    if (observation.actualPositive) {
      positive += 1
    }
    if (observation.predicted === 'positive') {
      if (observation.actualPositive) {
        truePositive += 1
      } else {
        falsePositive += 1
      }
    }
  }
  const samples = observations.length
  const predictedPositive = truePositive + falsePositive
  const probabilities = observations.map(observation => ({
    __proto__: null,
    actual: observation.actualPositive,
    probability: observation.positiveProbability,
  }))
  return {
    abstention: calibrationRatio(abstained, samples),
    brierScore: calibrationBrierScore(probabilities),
    calibrationError: calibrationExpectedError(probabilities),
    lowerConfidenceBound: calibrationWilsonLowerBound(
      truePositive,
      predictedPositive,
    ),
    precision: calibrationRatio(truePositive, predictedPositive),
    recall: calibrationRatio(truePositive, positive),
    samples,
  }
}

export function createToneCalibrationReceipt(config: {
  readonly classifierRevision: string
  readonly development: readonly ToneCalibrationObservation[]
  readonly holdout: readonly ToneCalibrationObservation[]
  readonly model: string
  readonly surface: ToneSurface
}): ToneCalibrationReceipt {
  assertDisjointFamilies(config.development, config.holdout)
  const metrics = measureToneCalibration(config.holdout)
  return {
    abstention: metrics.abstention,
    brierScore: metrics.brierScore,
    calibrationError: metrics.calibrationError,
    catalogVersion: TONE_CATALOG_VERSION,
    classifierRevision: config.classifierRevision,
    corpusDigest: toneCalibrationCorpusDigest(
      config.development,
      config.holdout,
    ),
    developmentFamilies: familyCount(config.development),
    developmentFamilyDigest: familyDigest(config.development),
    developmentSamples: config.development.length,
    holdoutFamilies: familyCount(config.holdout),
    holdoutFamilyDigest: familyDigest(config.holdout),
    holdoutSamples: metrics.samples,
    lowerConfidenceBound: metrics.lowerConfidenceBound,
    model: config.model,
    precision: metrics.precision,
    recall: metrics.recall,
    surface: config.surface,
  }
}

export function validToneCalibrationReceipt(
  evidence: ToneCalibrationEvidence,
  config: { readonly model: string; readonly surface: ToneSurface },
): boolean {
  let computed: ToneCalibrationReceipt
  try {
    computed = createToneCalibrationReceipt({
      classifierRevision: evidence.receipt.classifierRevision,
      development: evidence.development,
      holdout: evidence.holdout,
      model: evidence.receipt.model,
      surface: evidence.receipt.surface,
    })
  } catch {
    return false
  }
  const receipt = evidence.receipt
  return (
    receipt.catalogVersion === TONE_CATALOG_VERSION &&
    receipt.classifierRevision === TONE_CATALOG_VERSION &&
    receipt.model === config.model &&
    receipt.surface === config.surface &&
    receipt.developmentFamilies >= 2 &&
    receipt.holdoutFamilies >= 2 &&
    receipt.developmentSamples >= 30 &&
    calibrationReceiptMatches(receipt, computed) &&
    calibratedForAdvisory({
      lowerConfidenceBound: receipt.lowerConfidenceBound,
      precision: receipt.precision,
      samples: receipt.holdoutSamples,
    })
  )
}

export function toneCalibrationCorpusDigest(
  development: readonly ToneCalibrationObservation[],
  holdout: readonly ToneCalibrationObservation[],
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ development, holdout }))
    .digest('hex')
}

function assertDisjointFamilies(
  development: readonly ToneCalibrationObservation[],
  holdout: readonly ToneCalibrationObservation[],
): void {
  const developmentFamilies = new Set(development.map(item => item.family))
  const overlap = [
    ...new Set(
      holdout
        .map(item => item.family)
        .filter(family => developmentFamilies.has(family)),
    ),
  ]
  if (overlap.length > 0) {
    throw new TypeError(
      `Tone calibration failed. Where: source-family split. Saw: ${overlap.join(', ')} in development and holdout. Wanted: disjoint source families. Fix: move each family into one split.`,
    )
  }
}

function calibrationReceiptMatches(
  receipt: ToneCalibrationReceipt,
  computed: ToneCalibrationReceipt,
): boolean {
  return (
    receipt.corpusDigest === computed.corpusDigest &&
    receipt.developmentFamilyDigest === computed.developmentFamilyDigest &&
    receipt.developmentFamilies === computed.developmentFamilies &&
    receipt.developmentSamples === computed.developmentSamples &&
    receipt.holdoutFamilyDigest === computed.holdoutFamilyDigest &&
    receipt.holdoutFamilies === computed.holdoutFamilies &&
    receipt.holdoutSamples === computed.holdoutSamples &&
    nearlyEqual(receipt.abstention, computed.abstention) &&
    nearlyEqual(receipt.brierScore, computed.brierScore) &&
    nearlyEqual(receipt.calibrationError, computed.calibrationError) &&
    nearlyEqual(receipt.lowerConfidenceBound, computed.lowerConfidenceBound) &&
    nearlyEqual(receipt.precision, computed.precision) &&
    nearlyEqual(receipt.recall, computed.recall)
  )
}

function familyDigest(
  observations: readonly ToneCalibrationObservation[],
): string {
  return crypto
    .createHash('sha256')
    .update(
      [...new Set(observations.map(item => item.family))].toSorted().join('\n'),
    )
    .digest('hex')
}

function familyCount(
  observations: readonly ToneCalibrationObservation[],
): number {
  return new Set(observations.map(observation => observation.family)).size
}

function nearlyEqual(first: number, second: number): boolean {
  return Math.abs(first - second) <= Number.EPSILON
}
