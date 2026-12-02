import crypto from 'node:crypto'

import {
  calibrationBrierScore,
  calibrationExpectedError,
  calibrationRatio,
  calibrationWilsonLowerBound,
} from '../ai/review/jev/calibration.mts'

const COMMENT_CLASSIFIER_SURFACE = 'comment-accuracy'
const COMMENT_EXTRACTOR_REVISION = '1'
const COMMENT_POLICY_REVISION = '1'
const COMMENT_QUESTIONS_REVISION = '1'

export interface CommentCalibrationObservation {
  readonly actualContradiction: boolean
  readonly contradictionProbability: number
  readonly family: string
  readonly language: string
  readonly predicted: 'abstain' | 'contradicted' | 'other'
}

export interface CommentCalibrationMetrics {
  readonly abstention: number
  readonly brierScore: number
  readonly calibrationError: number
  readonly lowerConfidenceBound: number
  readonly precision: number
  readonly recall: number
  readonly samples: number
}

export interface CommentCalibrationReceipt extends CommentCalibrationMetrics {
  readonly classifierRevision: string
  readonly corpusDigest: string
  readonly developmentFamilies: number
  readonly developmentFamilyDigest: string
  readonly developmentSamples: number
  readonly extractorRevision: string
  readonly holdoutFamilies: number
  readonly holdoutFamilyDigest: string
  readonly model: string
  readonly policyRevision: string
  readonly questionsRevision: string
  readonly surface: typeof COMMENT_CLASSIFIER_SURFACE
}

export interface CommentCalibrationEvidence {
  readonly development: readonly CommentCalibrationObservation[]
  readonly holdout: readonly CommentCalibrationObservation[]
  readonly receipt: CommentCalibrationReceipt
}

export function commentReviewCanPromote(
  options?:
    | {
        readonly classifierRevision: string
        readonly evidence?: CommentCalibrationEvidence | undefined
        readonly language: string
        readonly model: string
      }
    | undefined,
): boolean {
  if (options === undefined || options.evidence === undefined) {
    return false
  }
  const { evidence } = options
  const config = { __proto__: null, ...options }
  let computed: CommentCalibrationReceipt
  try {
    computed = createCommentCalibrationReceipt({
      classifierRevision: evidence.receipt.classifierRevision,
      development: evidence.development,
      holdout: evidence.holdout,
      model: evidence.receipt.model,
    })
  } catch {
    return false
  }
  const receipt = evidence.receipt
  const languageMetrics = measureCommentCalibration(
    evidence.holdout.filter(item => item.language === config.language),
  )
  return (
    receipt.classifierRevision === config.classifierRevision &&
    receipt.model === config.model &&
    receipt.surface === COMMENT_CLASSIFIER_SURFACE &&
    receipt.extractorRevision === COMMENT_EXTRACTOR_REVISION &&
    receipt.policyRevision === COMMENT_POLICY_REVISION &&
    receipt.questionsRevision === COMMENT_QUESTIONS_REVISION &&
    receipt.developmentFamilies >= 2 &&
    receipt.holdoutFamilies >= 2 &&
    commentCalibrationReceiptMatches(receipt, computed) &&
    calibratedCommentMetrics(receipt) &&
    calibratedCommentMetrics(languageMetrics)
  )
}

export function createCommentCalibrationReceipt(config: {
  readonly classifierRevision: string
  readonly development: readonly CommentCalibrationObservation[]
  readonly holdout: readonly CommentCalibrationObservation[]
  readonly model: string
}): CommentCalibrationReceipt {
  assertCommentFamiliesDisjoint(config.development, config.holdout)
  const metrics = measureCommentCalibration(config.holdout)
  return {
    ...metrics,
    classifierRevision: config.classifierRevision,
    corpusDigest: commentCalibrationCorpusDigest(
      config.development,
      config.holdout,
    ),
    developmentFamilies: commentFamilyCount(config.development),
    developmentFamilyDigest: commentFamilyDigest(config.development),
    developmentSamples: config.development.length,
    extractorRevision: COMMENT_EXTRACTOR_REVISION,
    holdoutFamilies: commentFamilyCount(config.holdout),
    holdoutFamilyDigest: commentFamilyDigest(config.holdout),
    model: config.model,
    policyRevision: COMMENT_POLICY_REVISION,
    questionsRevision: COMMENT_QUESTIONS_REVISION,
    surface: COMMENT_CLASSIFIER_SURFACE,
  }
}

export function measureCommentCalibration(
  observations: readonly CommentCalibrationObservation[],
): CommentCalibrationMetrics {
  let abstained = 0
  let actualPositive = 0
  let falsePositive = 0
  let truePositive = 0
  for (let index = 0, { length } = observations; index < length; index += 1) {
    const observation = observations[index]!
    abstained += Number(observation.predicted === 'abstain')
    actualPositive += Number(observation.actualContradiction)
    if (observation.predicted === 'contradicted') {
      if (observation.actualContradiction) {
        truePositive += 1
      } else {
        falsePositive += 1
      }
    }
  }
  const probabilities = observations.map(observation => ({
    __proto__: null,
    actual: observation.actualContradiction,
    probability: observation.contradictionProbability,
  }))
  const predictedPositive = truePositive + falsePositive
  return {
    abstention: calibrationRatio(abstained, observations.length),
    brierScore: calibrationBrierScore(probabilities),
    calibrationError: calibrationExpectedError(probabilities),
    lowerConfidenceBound: calibrationWilsonLowerBound(
      truePositive,
      predictedPositive,
    ),
    precision: calibrationRatio(truePositive, predictedPositive),
    recall: calibrationRatio(truePositive, actualPositive),
    samples: observations.length,
  }
}

function assertCommentFamiliesDisjoint(
  development: readonly CommentCalibrationObservation[],
  holdout: readonly CommentCalibrationObservation[],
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
      `Comment calibration failed. Where: source-family split. Saw: ${overlap.join(', ')} in development and holdout. Wanted: disjoint source families. Fix: move each family into one split.`,
    )
  }
}

function calibratedCommentMetrics(metrics: CommentCalibrationMetrics): boolean {
  return (
    metrics.samples >= 30 &&
    metrics.precision >= 0.95 &&
    metrics.lowerConfidenceBound >= 0.9
  )
}

function commentCalibrationCorpusDigest(
  development: readonly CommentCalibrationObservation[],
  holdout: readonly CommentCalibrationObservation[],
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ development, holdout }))
    .digest('hex')
}

function commentCalibrationReceiptMatches(
  receipt: CommentCalibrationReceipt,
  computed: CommentCalibrationReceipt,
): boolean {
  return (
    receipt.corpusDigest === computed.corpusDigest &&
    receipt.developmentFamilyDigest === computed.developmentFamilyDigest &&
    receipt.developmentFamilies === computed.developmentFamilies &&
    receipt.developmentSamples === computed.developmentSamples &&
    receipt.holdoutFamilyDigest === computed.holdoutFamilyDigest &&
    receipt.holdoutFamilies === computed.holdoutFamilies &&
    receipt.samples === computed.samples &&
    commentMetricMatches(receipt.abstention, computed.abstention) &&
    commentMetricMatches(receipt.brierScore, computed.brierScore) &&
    commentMetricMatches(receipt.calibrationError, computed.calibrationError) &&
    commentMetricMatches(
      receipt.lowerConfidenceBound,
      computed.lowerConfidenceBound,
    ) &&
    commentMetricMatches(receipt.precision, computed.precision) &&
    commentMetricMatches(receipt.recall, computed.recall)
  )
}

function commentFamilyCount(
  observations: readonly CommentCalibrationObservation[],
): number {
  return new Set(observations.map(item => item.family)).size
}

function commentFamilyDigest(
  observations: readonly CommentCalibrationObservation[],
): string {
  return crypto
    .createHash('sha256')
    .update(
      [...new Set(observations.map(item => item.family))].toSorted().join('\n'),
    )
    .digest('hex')
}

function commentMetricMatches(first: number, second: number): boolean {
  return Math.abs(first - second) <= Number.EPSILON
}
