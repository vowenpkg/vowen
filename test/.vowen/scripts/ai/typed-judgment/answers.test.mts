import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseJudgmentResponse } from '../../../../../.vowen/scripts/ai/typed-judgment/answers.mts'
import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import { JUDGMENT_MODEL } from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import type {
  JudgmentQuestionKey,
  JudgmentQuestions,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

const kNoul = 'is_safe' as JudgmentQuestionKey
const kChoice = 'route' as JudgmentQuestionKey
const kScore = 'quality' as JudgmentQuestionKey

const QUESTIONS = {
  [kNoul]: {
    instructions: 'Check safety',
    statePaths: ['diff'],
    type: 'noul',
  },
  [kChoice]: {
    criteria: {
      fast: 'Fast path',
      safe: 'Safe path',
    },
    instructions: 'Pick route',
    statePaths: ['diff'],
    type: 'choice',
  },
  [kScore]: {
    instructions: 'Rate quality',
    levels: [
      { label: 'bad', score: -1, situation: 'Broken' },
      { label: 'ok', score: 0.5, situation: 'Acceptable' },
      { label: 'great', score: 2, situation: 'Excellent' },
    ],
    statePaths: ['diff'],
    type: 'score',
  },
} as const satisfies JudgmentQuestions

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    answers: {
      [kNoul]: { noul: 0.8, type: 'noul' },
      [kChoice]: {
        choice: 'safe',
        confidence: 0.9,
        probabilities: { fast: 0.1, safe: 0.9 },
        type: 'choice',
      },
      [kScore]: {
        confidence: 0.85,
        legend: { '0': 'Broken', '1': 'Acceptable', '2': 'Excellent' },
        probabilities: { '0': 0.1, '1': 0.2, '2': 0.7 },
        score: 1.6,
        type: 'score',
      },
    },
    model: JUDGMENT_MODEL,
    usage: { input_tokens: 120, output_tokens: 45 },
    ...overrides,
  }
}

function assertInvalidResponse(fn: () => unknown) {
  assert.throws(
    fn,
    error =>
      error instanceof JudgmentError && error.code === 'invalid_response',
  )
}

describe('typed-judgment answers', () => {
  it('parses valid noul, choice, and score answers and freezes outputs', () => {
    const result = parseJudgmentResponse(
      validPayload({ request_id: 'req_body_123' }),
      QUESTIONS,
      'req_header_ignored',
    )

    assert.equal(Object.isFrozen(result.answers), true)
    assert.equal(Object.isFrozen(result.receipt), true)
    assert.equal(Object.isFrozen(result.receipt.usage), true)

    assert.deepEqual(result.answers[kNoul], {
      probability: 0.8,
      type: 'noul',
    })
    assert.equal(result.answers[kChoice].choice, 'safe')
    assert.equal(result.answers[kChoice].confidence, 0.9)
    assert.equal(
      Object.getPrototypeOf(result.answers[kChoice].probabilities),
      null,
    )
    assert.deepEqual(
      { ...result.answers[kChoice].probabilities },
      { fast: 0.1, safe: 0.9 },
    )

    assert.equal(result.answers[kScore].confidence, 0.85)
    assert.equal(result.answers[kScore].type, 'score')
    assert.ok(
      Math.abs(result.answers[kScore].score - (-0.1 + 0.1 + 1.4)) < 1e-12,
    )
    assert.deepEqual(result.answers[kScore].weights, {
      bad: 0.1,
      great: 0.7,
      ok: 0.2,
    })

    assert.deepEqual(result.receipt, {
      costStatus: 'unavailable',
      model: JUDGMENT_MODEL,
      providerRequestId: 'req_body_123',
      usage: { inputTokens: 120, outputTokens: 45 },
      usageStatus: 'provider-reported',
    })
  })

  it('handles header request_id fallback and omits invalid or missing request_id', () => {
    const withHeader = parseJudgmentResponse(
      validPayload(),
      QUESTIONS,
      'req_hdr_1',
    )
    assert.equal(withHeader.receipt.providerRequestId, 'req_hdr_1')

    const withNonStringBody = parseJudgmentResponse(
      validPayload({ request_id: 999 }),
      QUESTIONS,
      'req_hdr_2',
    )
    assert.equal(withNonStringBody.receipt.providerRequestId, 'req_hdr_2')

    const withInvalidChars = parseJudgmentResponse(
      validPayload({ request_id: 'bad request id!' }),
      QUESTIONS,
      'req_hdr_ignored',
    )
    assert.equal('providerRequestId' in withInvalidChars.receipt, false)

    const withoutRequestId = parseJudgmentResponse(validPayload(), QUESTIONS)
    assert.equal('providerRequestId' in withoutRequestId.receipt, false)
  })

  it('rejects malformed root payloads and mismatched question keys', () => {
    for (const badRoot of [null, 'str', 42, []]) {
      assertInvalidResponse(() => parseJudgmentResponse(badRoot, QUESTIONS))
    }

    assertInvalidResponse(() =>
      parseJudgmentResponse({ ...validPayload(), extra: true }, QUESTIONS),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: null,
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        QUESTIONS,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: [],
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        QUESTIONS,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        validPayload({
          answers: { [kNoul]: { noul: 0.5, type: 'noul' } },
        }),
        QUESTIONS,
      ),
    )
  })

  it('rejects invalid noul, choice, score, and mismatched-type answers', () => {
    const singleNoul = {
      [kNoul]: QUESTIONS[kNoul],
    } as const satisfies JudgmentQuestions
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: { [kNoul]: null },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleNoul,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: { [kNoul]: { choice: 'a', type: 'choice' } },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleNoul,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: { [kNoul]: { extra: 1, noul: 0.5, type: 'noul' } },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleNoul,
      ),
    )
    for (const badProb of [-0.01, 1.01, Number.NaN, '0.5']) {
      assertInvalidResponse(() =>
        parseJudgmentResponse(
          {
            answers: { [kNoul]: { noul: badProb, type: 'noul' } },
            model: JUDGMENT_MODEL,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
          singleNoul,
        ),
      )
    }

    const singleChoice = {
      [kChoice]: QUESTIONS[kChoice],
    } as const satisfies JudgmentQuestions
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: {
            [kChoice]: { choice: 'safe', confidence: 0.5, type: 'choice' },
          },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleChoice,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: {
            [kChoice]: {
              choice: 'unknown',
              confidence: 0.5,
              probabilities: { fast: 0.5, safe: 0.5 },
              type: 'choice',
            },
          },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleChoice,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: {
            [kChoice]: {
              choice: 123,
              confidence: 0.5,
              probabilities: { fast: 0.5, safe: 0.5 },
              type: 'choice',
            },
          },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleChoice,
      ),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: {
            [kChoice]: {
              choice: 'safe',
              confidence: 2,
              probabilities: { fast: 0.5, safe: 0.5 },
              type: 'choice',
            },
          },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleChoice,
      ),
    )
    // Invalid probabilityMap cases: non-object, wrong keys, invalid probability value, sum out of tolerance.
    for (const badProbs of [
      null,
      { fast: 1 },
      { fast: -0.1, safe: 1.1 },
      { fast: 0.2, safe: 0.2 },
    ]) {
      assertInvalidResponse(() =>
        parseJudgmentResponse(
          {
            answers: {
              [kChoice]: {
                choice: 'safe',
                confidence: 0.5,
                probabilities: badProbs,
                type: 'choice',
              },
            },
            model: JUDGMENT_MODEL,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
          singleChoice,
        ),
      )
    }

    const singleScore = {
      [kScore]: QUESTIONS[kScore],
    } as const satisfies JudgmentQuestions
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        {
          answers: {
            [kScore]: { confidence: 0.5, score: 1, type: 'score' },
          },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        singleScore,
      ),
    )
    // Out-of-range score, non-object legend, wrong legend keys, wrong legend text, inconsistent weighted score.
    for (const badScoreAnswer of [
      {
        confidence: 1.5,
        legend: { '0': 'Broken', '1': 'Acceptable', '2': 'Excellent' },
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 1,
        type: 'score',
      },
      {
        confidence: 0.5,
        legend: { '0': 'Broken', '1': 'Acceptable', '2': 'Excellent' },
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 5,
        type: 'score',
      },
      {
        confidence: 0.5,
        legend: null,
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 1,
        type: 'score',
      },
      {
        confidence: 0.5,
        legend: { '0': 'Broken', '1': 'Acceptable' },
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 1,
        type: 'score',
      },
      {
        confidence: 0.5,
        legend: { '0': 'Wrong', '1': 'Acceptable', '2': 'Excellent' },
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 1,
        type: 'score',
      },
      {
        confidence: 0.5,
        legend: { '0': 'Broken', '1': 'Acceptable', '2': 'Excellent' },
        probabilities: { '0': 0, '1': 1, '2': 0 },
        score: 2,
        type: 'score',
      },
    ]) {
      assertInvalidResponse(() =>
        parseJudgmentResponse(
          {
            answers: { [kScore]: badScoreAnswer },
            model: JUDGMENT_MODEL,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
          singleScore,
        ),
      )
    }
  })

  it('rejects invalid receipt model or usage fields', () => {
    assertInvalidResponse(() =>
      parseJudgmentResponse(validPayload({ model: 'other-model' }), QUESTIONS),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(validPayload({ usage: null }), QUESTIONS),
    )
    assertInvalidResponse(() =>
      parseJudgmentResponse(
        validPayload({ usage: { input_tokens: 1 } }),
        QUESTIONS,
      ),
    )
    for (const badUsage of [
      { input_tokens: -1, output_tokens: 1 },
      { input_tokens: 1.5, output_tokens: 1 },
      { input_tokens: 1, output_tokens: -1 },
      { input_tokens: 1, output_tokens: '2' },
    ]) {
      assertInvalidResponse(() =>
        parseJudgmentResponse(validPayload({ usage: badUsage }), QUESTIONS),
      )
    }
  })
})
