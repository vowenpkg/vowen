import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  calibratedForAdvisory,
  createToneCalibrationReceipt,
  measureToneCalibration,
  toneCalibrationCorpusDigest,
  validToneCalibrationReceipt,
} from '../../../../../.vowen/scripts/prose/tone/calibration.mts'
import { TONE_CATALOG_VERSION } from '../../../../../.vowen/scripts/prose/tone/catalog.mts'
import type { ToneCalibrationObservation } from '../../../../../.vowen/scripts/prose/tone/types.mts'

function buildObservations(
  count: number,
  families: readonly string[],
  overrides: Partial<ToneCalibrationObservation> = {},
): ToneCalibrationObservation[] {
  return Array.from({ length: count }, (_unused, index) => ({
    actualPositive: true,
    family: families[index % families.length]!,
    predicted: 'positive',
    positiveProbability: 0.96,
    ...overrides,
  }))
}

describe('tone/calibration', () => {
  test('calibratedForAdvisory checks samples, precision, and lowerConfidenceBound thresholds', () => {
    assert.equal(
      calibratedForAdvisory({
        lowerConfidenceBound: 0.9,
        precision: 0.95,
        samples: 30,
      }),
      true,
    )
    assert.equal(
      calibratedForAdvisory({
        lowerConfidenceBound: 0.9,
        precision: 0.95,
        samples: 29,
      }),
      false,
    )
    assert.equal(
      calibratedForAdvisory({
        lowerConfidenceBound: 0.9,
        precision: 0.9499,
        samples: 30,
      }),
      false,
    )
    assert.equal(
      calibratedForAdvisory({
        lowerConfidenceBound: 0.8999,
        precision: 0.95,
        samples: 30,
      }),
      false,
    )
  })

  test('measureToneCalibration handles empty and mixed predictions', () => {
    assert.deepEqual(measureToneCalibration([]), {
      abstention: 0,
      brierScore: 0,
      calibrationError: 0,
      lowerConfidenceBound: 0,
      precision: 0,
      recall: 0,
      samples: 0,
    })

    const observations: ToneCalibrationObservation[] = [
      {
        actualPositive: true,
        family: 'a',
        predicted: 'positive',
        positiveProbability: 0.9,
      },
      {
        actualPositive: false,
        family: 'a',
        predicted: 'positive',
        positiveProbability: 0.8,
      },
      {
        actualPositive: true,
        family: 'b',
        predicted: 'negative',
        positiveProbability: 0.2,
      },
      {
        actualPositive: false,
        family: 'b',
        predicted: 'abstain',
        positiveProbability: 0.5,
      },
    ]

    const metrics = measureToneCalibration(observations)
    assert.equal(metrics.samples, 4)
    assert.equal(metrics.abstention, 0.25)
    assert.equal(metrics.precision, 0.5)
    assert.equal(metrics.recall, 0.5)
    assert.ok(metrics.brierScore > 0)
    assert.ok(metrics.calibrationError >= 0)
    assert.ok(metrics.lowerConfidenceBound > 0)
  })

  test('createToneCalibrationReceipt builds receipt and rejects overlapping families', () => {
    const development = buildObservations(30, ['dev-a', 'dev-b'])
    const holdout = buildObservations(30, ['hold-a', 'hold-b'])

    const receipt = createToneCalibrationReceipt({
      classifierRevision: TONE_CATALOG_VERSION,
      development,
      holdout,
      model: 'claude-sonnet',
      surface: 'agent-reply',
    })

    assert.equal(receipt.catalogVersion, TONE_CATALOG_VERSION)
    assert.equal(receipt.classifierRevision, TONE_CATALOG_VERSION)
    assert.equal(
      receipt.corpusDigest,
      toneCalibrationCorpusDigest(development, holdout),
    )
    assert.equal(receipt.developmentFamilies, 2)
    assert.equal(receipt.developmentSamples, 30)
    assert.equal(receipt.holdoutFamilies, 2)
    assert.equal(receipt.holdoutSamples, 30)
    assert.equal(receipt.precision, 1)
    assert.equal(receipt.recall, 1)
    assert.equal(receipt.abstention, 0)
    assert.equal(receipt.model, 'claude-sonnet')
    assert.equal(receipt.surface, 'agent-reply')

    assert.throws(
      () =>
        createToneCalibrationReceipt({
          classifierRevision: TONE_CATALOG_VERSION,
          development: buildObservations(2, ['shared-1', 'dev-only']),
          holdout: buildObservations(3, ['shared-1', 'hold-only']),
          model: 'claude-sonnet',
          surface: 'agent-reply',
        }),
      (error: unknown) =>
        error instanceof TypeError &&
        error.message.includes('shared-1 in development and holdout'),
    )
  })

  test('validToneCalibrationReceipt validates evidence, epsilon tolerances, and all failure modes', () => {
    const development = buildObservations(30, ['dev-1', 'dev-2'])
    const holdout = buildObservations(40, ['hold-1', 'hold-2'])
    const receipt = createToneCalibrationReceipt({
      classifierRevision: TONE_CATALOG_VERSION,
      development,
      holdout,
      model: 'claude-sonnet',
      surface: 'documentation',
    })
    const config = { model: 'claude-sonnet', surface: 'documentation' } as const

    assert.equal(
      validToneCalibrationReceipt({ development, holdout, receipt }, config),
      true,
    )

    // Floating-point drift within Number.EPSILON still passes.
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout,
          receipt: {
            ...receipt,
            brierScore: receipt.brierScore + Number.EPSILON / 2,
          },
        },
        config,
      ),
      true,
    )

    // Overlapping families caught and returns false.
    assert.equal(
      validToneCalibrationReceipt(
        {
          development: buildObservations(30, ['overlap', 'dev-2']),
          holdout: buildObservations(30, ['overlap', 'hold-2']),
          receipt,
        },
        config,
      ),
      false,
    )

    // Catalog version, classifier revision, model, and surface mismatches.
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout,
          receipt: { ...receipt, catalogVersion: '999' },
        },
        config,
      ),
      false,
    )
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout,
          receipt: { ...receipt, classifierRevision: '999' },
        },
        config,
      ),
      false,
    )
    assert.equal(
      validToneCalibrationReceipt(
        { development, holdout, receipt },
        { model: 'other-model', surface: 'documentation' },
      ),
      false,
    )
    assert.equal(
      validToneCalibrationReceipt(
        { development, holdout, receipt },
        { model: 'claude-sonnet', surface: 'agent-reply' },
      ),
      false,
    )

    // Insufficient families or development samples.
    const singleDevFamily = buildObservations(30, ['only-dev'])
    assert.equal(
      validToneCalibrationReceipt(
        {
          development: singleDevFamily,
          holdout,
          receipt: createToneCalibrationReceipt({
            classifierRevision: TONE_CATALOG_VERSION,
            development: singleDevFamily,
            holdout,
            model: config.model,
            surface: config.surface,
          }),
        },
        config,
      ),
      false,
    )

    const singleHoldFamily = buildObservations(40, ['only-hold'])
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout: singleHoldFamily,
          receipt: createToneCalibrationReceipt({
            classifierRevision: TONE_CATALOG_VERSION,
            development,
            holdout: singleHoldFamily,
            model: config.model,
            surface: config.surface,
          }),
        },
        config,
      ),
      false,
    )

    const smallDev = buildObservations(29, ['dev-1', 'dev-2'])
    assert.equal(
      validToneCalibrationReceipt(
        {
          development: smallDev,
          holdout,
          receipt: createToneCalibrationReceipt({
            classifierRevision: TONE_CATALOG_VERSION,
            development: smallDev,
            holdout,
            model: config.model,
            surface: config.surface,
          }),
        },
        config,
      ),
      false,
    )

    // Tampered metric or digest fails calibrationReceiptMatches.
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout,
          receipt: { ...receipt, corpusDigest: 'tampered' },
        },
        config,
      ),
      false,
    )
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout,
          receipt: { ...receipt, recall: receipt.recall - 0.01 },
        },
        config,
      ),
      false,
    )

    // Fails calibratedForAdvisory when holdout precision is too low.
    const lowPrecisionHoldout = [
      ...buildObservations(20, ['hold-1', 'hold-2']),
      ...buildObservations(10, ['hold-1', 'hold-2'], { actualPositive: false }),
    ]
    assert.equal(
      validToneCalibrationReceipt(
        {
          development,
          holdout: lowPrecisionHoldout,
          receipt: createToneCalibrationReceipt({
            classifierRevision: TONE_CATALOG_VERSION,
            development,
            holdout: lowPrecisionHoldout,
            model: config.model,
            surface: config.surface,
          }),
        },
        config,
      ),
      false,
    )
  })
})
