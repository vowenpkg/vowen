import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import { JUDGMENT_MODEL } from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import {
  providerQuestionAsDomain,
  serializeJudgmentProviderRequest,
} from '../../../../../.vowen/scripts/ai/typed-judgment/provider.mts'
import {
  createChoiceQuestion,
  createNoulQuestion,
  createScoreQuestion,
} from '../../../../../.vowen/scripts/ai/typed-judgment/questions.mts'

describe('typed-judgment provider', () => {
  it('serializes noul, choice, and score questions for the provider', () => {
    const noulBare = createNoulQuestion('Is this safe?')
    const noulBounded = createNoulQuestion('Should this pass?', {
      false: 'Reject change',
      true: 'Allow change',
    })
    const choice = createChoiceQuestion('Pick one category', {
      alpha: 'First category',
      beta: 'Second category',
    })
    const score = createScoreQuestion('Rate the implementation quality', [
      { label: 'low', score: 0, situation: 'Fails checks' },
      { label: 'high', score: 1, situation: 'Passes checks' },
    ])

    const serialized = serializeJudgmentProviderRequest(
      { ok: true },
      {
        choice_q: choice,
        noul_bare: noulBare,
        noul_bounded: noulBounded,
        score_q: score,
      },
    )
    assert.deepEqual(JSON.parse(serialized), {
      model: JUDGMENT_MODEL,
      questions: {
        choice_q: {
          criteria: { alpha: 'First category', beta: 'Second category' },
          instructions: 'Pick one category',
          type: 'choice',
        },
        noul_bare: {
          instructions: 'Is this safe?',
          type: 'noul',
        },
        noul_bounded: {
          criteria: { false: 'Reject change', true: 'Allow change' },
          instructions: 'Should this pass?',
          type: 'noul',
        },
        score_q: {
          criteria: ['Fails checks', 'Passes checks'],
          instructions: 'Rate the implementation quality',
          type: 'score',
        },
      },
      state: { ok: true },
    })
  })

  it('converts valid wire questions back to domain questions', () => {
    assert.deepEqual(
      providerQuestionAsDomain({
        instructions: 'Is this safe?',
        type: 'noul',
      }),
      {
        instructions: 'Is this safe?',
        statePaths: [],
        type: 'noul',
      },
    )

    assert.deepEqual(
      providerQuestionAsDomain({
        criteria: { false: 'No', true: 'Yes' },
        instructions: 'Should this pass?',
        type: 'noul',
      }),
      {
        criteria: { false: 'No', true: 'Yes' },
        instructions: 'Should this pass?',
        statePaths: [],
        type: 'noul',
      },
    )

    assert.deepEqual(
      providerQuestionAsDomain({
        criteria: { a: 'Option A', b: 'Option B' },
        instructions: 'Pick one',
        type: 'choice',
      }),
      {
        criteria: { a: 'Option A', b: 'Option B' },
        instructions: 'Pick one',
        statePaths: [],
        type: 'choice',
      },
    )

    const score = providerQuestionAsDomain({
      criteria: ['Poor', 'Great'],
      instructions: 'Rate quality',
      type: 'score',
    })
    assert.equal(score.type, 'score')
    assert.equal(score.instructions, 'Rate quality')
    assert.deepEqual(score.statePaths, [])
    if (score.type === 'score') {
      assert.equal(score.levels.length, 2)
      assert.equal(Object.getPrototypeOf(score.levels[0]), null)
      assert.equal(score.levels[0]?.label, 'level_0')
      assert.equal(score.levels[0]?.score, 0)
      assert.equal(score.levels[0]?.situation, 'Poor')
      assert.equal(score.levels[1]?.label, 'level_1')
      assert.equal(score.levels[1]?.score, 1)
      assert.equal(score.levels[1]?.situation, 'Great')
    }
  })

  it('rejects malformed wire questions with invalid_request', () => {
    const invalidInputs: unknown[] = [
      null,
      'string',
      [],
      { type: 'noul' },
      { instructions: 123, type: 'noul' },
      { extra: true, instructions: 'Is safe?', type: 'noul' },
      { criteria: undefined, extra: 1, instructions: 'Is safe?', type: 'noul' },
      { instructions: 'Pick one', type: 'choice' },
      { criteria: { a: 'A' }, extra: 1, instructions: 'Pick', type: 'choice' },
      { criteria: 'not-array', instructions: 'Score', type: 'score' },
      { criteria: ['Poor'], extra: 1, instructions: 'Score', type: 'score' },
      { instructions: 'Score', type: 'score' },
      { criteria: {}, instructions: 'Unknown', type: 'other' },
    ]
    for (const input of invalidInputs) {
      assert.throws(
        () => providerQuestionAsDomain(input),
        error =>
          error instanceof JudgmentError && error.code === 'invalid_request',
      )
    }
  })
})
