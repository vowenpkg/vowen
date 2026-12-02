import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import type {
  JudgmentQuestions,
  JudgmentResult,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import { createToneCalibrationReceipt } from '../../../../../.vowen/scripts/prose/tone/calibration.mts'
import { TONE_CATALOG_VERSION } from '../../../../../.vowen/scripts/prose/tone/catalog.mts'
import { evaluateTone } from '../../../../../.vowen/scripts/prose/tone/evaluate.mts'
import { offToneConfig } from '../../../../../.vowen/scripts/prose/tone/settings.mts'
import type {
  ToneCalibrationEvidence,
  ToneCalibrationObservation,
  ToneConfig,
  ToneSurface,
} from '../../../../../.vowen/scripts/prose/tone/types.mts'

function makeEnabledConfig(overrides: Partial<ToneConfig> = {}): ToneConfig {
  return {
    externalTransmissionAccepted: true,
    externalTransmissionScope: 'user',
    surfaces: { 'agent-reply': 'advisory' },
    ...overrides,
  }
}

function makeSuccessResult(
  options: {
    clarity?: string
    confidence?: number
    constructiveness?: string
    literalness?: string
    model?: string
    tension?: string
  } = {},
): JudgmentResult<JudgmentQuestions> {
  const confidence = options.confidence ?? 0.92
  const clarityWinner = options.clarity ?? 'clear'
  const constructivenessWinner = options.constructiveness ?? 'actionable'
  const literalnessWinner = options.literalness ?? 'literal'
  const tensionWinner = options.tension ?? 'measured'

  const dist = (labels: readonly string[], winner: string) =>
    Object.fromEntries(labels.map(label => [label, label === winner ? 1 : 0]))

  return {
    answers: {
      clarity: {
        choice: clarityWinner,
        confidence,
        probabilities: dist(
          ['clear', 'ambiguous', 'missing_context'],
          clarityWinner,
        ),
        type: 'choice',
      },
      constructiveness: {
        choice: constructivenessWinner,
        confidence,
        probabilities: dist(
          ['actionable', 'informational', 'dismissive', 'insufficient_context'],
          constructivenessWinner,
        ),
        type: 'choice',
      },
      literalness: {
        choice: literalnessWinner,
        confidence,
        probabilities: dist(
          ['literal', 'figurative', 'sarcastic', 'insufficient_context'],
          literalnessWinner,
        ),
        type: 'choice',
      },
      tension: {
        choice: tensionWinner,
        confidence,
        probabilities: dist(
          [
            'measured',
            'confrontational',
            'personally_hostile',
            'insufficient_context',
          ],
          tensionWinner,
        ),
        type: 'choice',
      },
    } as unknown as Extract<
      JudgmentResult<JudgmentQuestions>,
      { ok: true }
    >['answers'],
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: options.model ?? 'tone-model-v1',
      usage: { inputTokens: 25, outputTokens: 12 },
      usageStatus: 'provider-reported',
    },
  }
}

function makeObservations(
  families: readonly [string, string],
  count: number,
): ToneCalibrationObservation[] {
  return Array.from({ length: count }, (_, index) => ({
    actualPositive: true,
    family: families[index % 2]!,
    positiveProbability: 0.96,
    predicted: 'positive',
  }))
}

function makeCalibrationEvidence(
  model: string,
  surface: ToneSurface,
): ToneCalibrationEvidence {
  const development = makeObservations(['dev-a', 'dev-b'], 30)
  const holdout = makeObservations(['hold-a', 'hold-b'], 40)
  return {
    development,
    holdout,
    receipt: createToneCalibrationReceipt({
      classifierRevision: TONE_CATALOG_VERSION,
      development,
      holdout,
      model,
      surface,
    }),
  }
}

describe('prose tone evaluate', () => {
  it('skips when mode is off or input is ineligible', async () => {
    const offResult = await evaluateTone(
      'Please check this.',
      'agent-reply',
      offToneConfig(),
    )
    assert.equal(offResult.receipt.status, 'skipped')
    assert.equal(offResult.receipt.reason, 'not-opted-in')
    assert.equal(offResult.receipt.requestCount, 0)
    assert.equal(offResult.receipt.settingsVersion, '1')

    const privateInput = await evaluateTone(
      'Check /Users/alice/notes.md',
      'agent-reply',
      makeEnabledConfig({ settingsVersion: '3' }),
    )
    assert.equal(privateInput.receipt.status, 'skipped')
    assert.equal(privateInput.receipt.reason, 'private-content')
    assert.equal(privateInput.receipt.settingsVersion, '3')
  })

  it('returns unavailable when evaluator is missing or signal is already aborted', async () => {
    const noProvider = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
    )
    assert.equal(noProvider.receipt.status, 'unavailable')
    assert.equal(noProvider.receipt.reason, 'provider-unavailable')
    assert.equal(noProvider.receipt.requestCount, 0)

    let called = false
    const preAborted = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          called = true
          return makeSuccessResult()
        },
        signal: AbortSignal.abort(),
      },
    )
    assert.equal(called, false)
    assert.equal(preAborted.receipt.status, 'unavailable')
    assert.equal(preAborted.receipt.reason, 'cancelled')
    assert.equal(preAborted.receipt.requestCount, 0)
  })

  it('skips as private-content if stripping spans reassembles a secret in the request', async () => {
    const splitSecret = ['sk', 'ant', '`ignored`z9y8x7w6v5u4t3s2r1q0p'].join(
      '-',
    )
    let called = false
    const outcome = await evaluateTone(
      splitSecret,
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          called = true
          return makeSuccessResult()
        },
      },
    )
    assert.equal(called, false)
    assert.equal(outcome.receipt.status, 'skipped')
    assert.equal(outcome.receipt.reason, 'private-content')
  })

  it('handles cancellation, provider failure codes, and malformed responses', async () => {
    const controller = new AbortController()
    const cancelledMidflight = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          controller.abort()
          return makeSuccessResult()
        },
        signal: controller.signal,
      },
    )
    assert.equal(cancelledMidflight.receipt.status, 'unavailable')
    assert.equal(cancelledMidflight.receipt.reason, 'cancelled')
    assert.equal(cancelledMidflight.receipt.requestCount, 1)

    const unavailableResult = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => ({
          code: 'budget_exhausted',
          ok: false,
          status: 'unavailable',
        }),
      },
    )
    assert.equal(unavailableResult.receipt.status, 'unavailable')
    assert.equal(unavailableResult.receipt.reason, 'budget_exhausted')
    assert.equal(unavailableResult.receipt.requestCount, 1)

    const malformed = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => ({
          answers: {} as Extract<
            JudgmentResult<JudgmentQuestions>,
            { ok: true }
          >['answers'],
          ok: true,
          receipt: {
            costStatus: 'unavailable',
            model: 'tone-model-v1',
            usage: { inputTokens: 5, outputTokens: 1 },
            usageStatus: 'provider-reported',
          },
        }),
      },
    )
    assert.equal(malformed.receipt.status, 'unavailable')
    assert.equal(malformed.receipt.reason, 'malformed-response')
    assert.equal(malformed.receipt.requestCount, 1)
  })

  it('handles thrown errors with abort signal, JudgmentError, and unknown errors', async () => {
    const controller = new AbortController()
    const abortedThrow = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          controller.abort()
          throw new Error('aborted')
        },
        signal: controller.signal,
      },
    )
    assert.equal(abortedThrow.receipt.status, 'unavailable')
    assert.equal(abortedThrow.receipt.reason, 'cancelled')
    assert.equal(abortedThrow.receipt.requestCount, 1)

    const judgmentError = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          throw new JudgmentError('timed_out')
        },
      },
    )
    assert.equal(judgmentError.receipt.status, 'unavailable')
    assert.equal(judgmentError.receipt.reason, 'timed_out')
    assert.equal(judgmentError.receipt.requestCount, 1)

    const unknownError = await evaluateTone(
      'Please review the diff.',
      'agent-reply',
      makeEnabledConfig(),
      {
        evaluateJudgment: async () => {
          throw new Error('boom')
        },
      },
    )
    assert.equal(unknownError.receipt.status, 'unavailable')
    assert.equal(unknownError.receipt.reason, 'provider-unavailable')
    assert.equal(unknownError.receipt.requestCount, 1)
  })

  it('returns advisory receipts and emits reminders only when calibrated and advisory mode is active', async () => {
    const model = 'tone-model-v1'
    const evidence = makeCalibrationEvidence(model, 'agent-reply')

    const withReminder = await evaluateTone(
      'This is sloppy work.',
      'agent-reply',
      makeEnabledConfig({ calibrationEvidence: [evidence] }),
      {
        evaluateJudgment: async () =>
          makeSuccessResult({
            confidence: 0.93,
            model,
            tension: 'personally_hostile',
          }),
      },
    )
    assert.equal(withReminder.receipt.status, 'advisory')
    assert.equal(withReminder.receipt.reason, 'advisory-only')
    assert.equal(withReminder.receipt.requestCount, 1)
    assert.equal(withReminder.receipt.model, model)
    assert.deepEqual(withReminder.receipt.usage, { input: 25, output: 12 })
    assert.equal(withReminder.receipt.confidence, 0.93)
    assert.equal(
      withReminder.reminder,
      'Review wording that targets a person. State the technical problem and the required action.',
    )

    const wrongModel = await evaluateTone(
      'This is sloppy work.',
      'agent-reply',
      makeEnabledConfig({ calibrationEvidence: [evidence] }),
      {
        evaluateJudgment: async () =>
          makeSuccessResult({
            confidence: 0.93,
            model: 'other-model',
            tension: 'personally_hostile',
          }),
      },
    )
    assert.equal(wrongModel.receipt.status, 'advisory')
    assert.equal(wrongModel.reminder, undefined)

    const shadowMode = await evaluateTone(
      'This is sloppy work.',
      'agent-reply',
      makeEnabledConfig({
        calibrationEvidence: [evidence],
        surfaces: { 'agent-reply': 'shadow' },
      }),
      {
        evaluateJudgment: async () =>
          makeSuccessResult({
            confidence: 0.93,
            model,
            tension: 'personally_hostile',
          }),
      },
    )
    assert.equal(shadowMode.receipt.status, 'advisory')
    assert.equal(shadowMode.reminder, undefined)
  })
})
