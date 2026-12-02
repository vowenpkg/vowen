import assert from 'node:assert/strict'
import test from 'node:test'

import {
  commentReviewCanPromote,
  createCommentCalibrationReceipt,
  measureCommentCalibration,
  type CommentCalibrationEvidence,
  type CommentCalibrationObservation,
  type CommentCalibrationReceipt,
} from '../../../../.vowen/scripts/comment-review/calibration.mts'

function makeObservation(
  overrides?: Partial<CommentCalibrationObservation>,
): CommentCalibrationObservation {
  return {
    actualContradiction: true,
    contradictionProbability: 0.98,
    family: 'holdout-a',
    language: 'typescript',
    predicted: 'contradicted',
    ...overrides,
  }
}

function makePassingEvidence(): CommentCalibrationEvidence {
  const development: CommentCalibrationObservation[] = [
    makeObservation({ family: 'dev-a', language: 'typescript' }),
    makeObservation({ family: 'dev-b', language: 'go' }),
  ]
  const holdout: CommentCalibrationObservation[] = []
  for (let index = 0; index < 25; index += 1) {
    holdout.push(
      makeObservation({ family: 'holdout-a', language: 'typescript' }),
    )
    holdout.push(
      makeObservation({ family: 'holdout-b', language: 'typescript' }),
    )
  }
  const receipt = createCommentCalibrationReceipt({
    classifierRevision: 'rev-1',
    development,
    holdout,
    model: 'model-1',
  })
  return { development, holdout, receipt }
}

test('measureCommentCalibration handles empty and mixed prediction outcomes', () => {
  assert.deepEqual(measureCommentCalibration([]), {
    abstention: 0,
    brierScore: 0,
    calibrationError: 0,
    lowerConfidenceBound: 0,
    precision: 0,
    recall: 0,
    samples: 0,
  })

  const observations: CommentCalibrationObservation[] = [
    makeObservation({
      actualContradiction: true,
      contradictionProbability: 0.9,
      predicted: 'contradicted',
    }),
    makeObservation({
      actualContradiction: false,
      contradictionProbability: 0.8,
      predicted: 'contradicted',
    }),
    makeObservation({
      actualContradiction: true,
      contradictionProbability: 0.4,
      predicted: 'abstain',
    }),
    makeObservation({
      actualContradiction: false,
      contradictionProbability: 0.1,
      predicted: 'other',
    }),
    makeObservation({
      actualContradiction: true,
      contradictionProbability: 0.2,
      predicted: 'other',
    }),
  ]

  const metrics = measureCommentCalibration(observations)
  assert.equal(metrics.samples, 5)
  assert.equal(metrics.abstention, 0.2)
  assert.equal(metrics.precision, 0.5)
  assert.ok(Math.abs(metrics.recall - 1 / 3) < 1e-12)
  assert.ok(metrics.brierScore > 0)
  assert.ok(metrics.calibrationError > 0)
  assert.ok(metrics.lowerConfidenceBound > 0)
})

test('createCommentCalibrationReceipt validates disjoint families and computes digests', () => {
  const development = [
    makeObservation({ family: 'dev-1' }),
    makeObservation({ family: 'dev-2' }),
  ]
  const holdout = [
    makeObservation({ family: 'holdout-1' }),
    makeObservation({ family: 'holdout-2' }),
  ]

  const receipt = createCommentCalibrationReceipt({
    classifierRevision: 'cls-1',
    development,
    holdout,
    model: 'mdl-1',
  })
  assert.equal(receipt.classifierRevision, 'cls-1')
  assert.equal(receipt.model, 'mdl-1')
  assert.equal(receipt.surface, 'comment-accuracy')
  assert.equal(receipt.extractorRevision, '1')
  assert.equal(receipt.policyRevision, '1')
  assert.equal(receipt.questionsRevision, '1')
  assert.equal(receipt.developmentFamilies, 2)
  assert.equal(receipt.developmentSamples, 2)
  assert.equal(receipt.holdoutFamilies, 2)
  assert.equal(receipt.samples, 2)
  assert.equal(receipt.corpusDigest.length, 64)
  assert.equal(receipt.developmentFamilyDigest.length, 64)
  assert.equal(receipt.holdoutFamilyDigest.length, 64)

  assert.throws(
    () =>
      createCommentCalibrationReceipt({
        classifierRevision: 'cls-1',
        development: [makeObservation({ family: 'shared' })],
        holdout: [
          makeObservation({ family: 'shared' }),
          makeObservation({ family: 'shared' }),
        ],
        model: 'mdl-1',
      }),
    (error: unknown) =>
      error instanceof TypeError &&
      error.message.includes('shared in development and holdout'),
  )
})

test('commentReviewCanPromote accepts calibrated evidence and rejects invalid inputs', () => {
  assert.equal(commentReviewCanPromote(), false)
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  const passing = makePassingEvidence()
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: passing,
      language: 'typescript',
      model: 'model-1',
    }),
    true,
  )

  const overlapping: CommentCalibrationEvidence = {
    ...passing,
    development: [makeObservation({ family: 'holdout-a' })],
  }
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: overlapping,
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'other-rev',
      evidence: passing,
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: passing,
      language: 'typescript',
      model: 'other-model',
    }),
    false,
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: passing,
      language: 'rust',
      model: 'model-1',
    }),
    false,
  )

  const receiptFields: Array<Partial<CommentCalibrationReceipt>> = [
    { surface: 'other-surface' as CommentCalibrationReceipt['surface'] },
    { extractorRevision: '2' },
    { policyRevision: '2' },
    { questionsRevision: '2' },
    { corpusDigest: 'tampered' },
    { developmentFamilyDigest: 'tampered' },
    { developmentSamples: 999 },
    { holdoutFamilyDigest: 'tampered' },
    { samples: 999 },
    { abstention: 0.5 },
    { brierScore: 0.5 },
    { calibrationError: 0.5 },
    { lowerConfidenceBound: 0.5 },
    { precision: 0.5 },
    { recall: 0.5 },
  ]
  for (const patch of receiptFields) {
    assert.equal(
      commentReviewCanPromote({
        classifierRevision: 'rev-1',
        evidence: {
          ...passing,
          receipt: { ...passing.receipt, ...patch },
        },
        language: 'typescript',
        model: 'model-1',
      }),
      false,
    )
  }

  const singleDevFamily = [makeObservation({ family: 'dev-only' })]
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: {
        development: singleDevFamily,
        holdout: passing.holdout,
        receipt: createCommentCalibrationReceipt({
          classifierRevision: 'rev-1',
          development: singleDevFamily,
          holdout: passing.holdout,
          model: 'model-1',
        }),
      },
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  const singleHoldoutFamily = Array.from({ length: 40 }, () =>
    makeObservation({ family: 'holdout-only', language: 'typescript' }),
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: {
        development: passing.development,
        holdout: singleHoldoutFamily,
        receipt: createCommentCalibrationReceipt({
          classifierRevision: 'rev-1',
          development: passing.development,
          holdout: singleHoldoutFamily,
          model: 'model-1',
        }),
      },
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  const lowPrecisionHoldout: CommentCalibrationObservation[] = Array.from(
    { length: 36 },
    (_, index) =>
      makeObservation({
        actualContradiction: index < 34,
        family: index % 2 === 0 ? 'holdout-a' : 'holdout-b',
        language: 'typescript',
      }),
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: {
        development: passing.development,
        holdout: lowPrecisionHoldout,
        receipt: createCommentCalibrationReceipt({
          classifierRevision: 'rev-1',
          development: passing.development,
          holdout: lowPrecisionHoldout,
          model: 'model-1',
        }),
      },
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  const lowLcbHoldout: CommentCalibrationObservation[] = Array.from(
    { length: 30 },
    (_, index) =>
      makeObservation({
        actualContradiction: index !== 0,
        family: index % 2 === 0 ? 'holdout-a' : 'holdout-b',
        language: 'typescript',
      }),
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: {
        development: passing.development,
        holdout: lowLcbHoldout,
        receipt: createCommentCalibrationReceipt({
          classifierRevision: 'rev-1',
          development: passing.development,
          holdout: lowLcbHoldout,
          model: 'model-1',
        }),
      },
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )

  const smallHoldout = Array.from({ length: 10 }, (_, index) =>
    makeObservation({
      family: index % 2 === 0 ? 'holdout-a' : 'holdout-b',
      language: 'typescript',
    }),
  )
  assert.equal(
    commentReviewCanPromote({
      classifierRevision: 'rev-1',
      evidence: {
        development: passing.development,
        holdout: smallHoldout,
        receipt: createCommentCalibrationReceipt({
          classifierRevision: 'rev-1',
          development: passing.development,
          holdout: smallHoldout,
          model: 'model-1',
        }),
      },
      language: 'typescript',
      model: 'model-1',
    }),
    false,
  )
})
