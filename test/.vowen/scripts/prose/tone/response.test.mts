import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  JudgmentQuestions,
  JudgmentSuccess,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import { parseToneLabels } from '../../../../../.vowen/scripts/prose/tone/response.mts'

function makeSuccess(
  answers: Record<string, unknown>,
): JudgmentSuccess<JudgmentQuestions> {
  return {
    answers: answers as JudgmentSuccess<JudgmentQuestions>['answers'],
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: 'test-model',
      usage: { inputTokens: 10, outputTokens: 5 },
      usageStatus: 'provider-reported',
    },
  }
}

function validAnswers() {
  return {
    clarity: {
      choice: 'missing_context',
      confidence: 0.92,
      probabilities: {
        ambiguous: 0.1,
        clear: 0.2,
        missing_context: 0.7,
      },
      type: 'choice',
    },
    constructiveness: {
      choice: 'actionable',
      confidence: 0.88,
      probabilities: {
        actionable: 0.8,
        dismissive: 0.05,
        informational: 0.1,
        insufficient_context: 0.05,
      },
      type: 'choice',
    },
    literalness: {
      choice: 'literal',
      confidence: 0.95,
      probabilities: {
        figurative: 0.05,
        insufficient_context: 0.05,
        literal: 0.85,
        sarcastic: 0.05,
      },
      type: 'choice',
    },
    tension: {
      choice: 'personally_hostile',
      confidence: 0.9,
      probabilities: {
        confrontational: 0.1,
        insufficient_context: 0.05,
        measured: 0.05,
        personally_hostile: 0.8,
      },
      type: 'choice',
    },
  }
}

describe('prose tone response', () => {
  it('parses valid distributions, maps wire labels to catalog labels, and takes min confidence', () => {
    const parsed = parseToneLabels(makeSuccess(validAnswers()))
    assert.ok(parsed !== undefined)
    assert.equal(Object.getPrototypeOf(parsed), null)
    assert.equal(Object.getPrototypeOf(parsed.labels), null)
    assert.equal(Object.getPrototypeOf(parsed.distributions), null)
    assert.equal(parsed.confidence, 0.88)
    assert.deepEqual(
      { ...parsed.labels },
      {
        clarity: 'missing-context',
        constructiveness: 'actionable',
        literalness: 'literal',
        tension: 'personally-hostile',
      },
    )
    assert.deepEqual(parsed.distributions['clarity'], {
      ambiguous: 0.1,
      clear: 0.2,
      'missing-context': 0.7,
    })
    assert.deepEqual(parsed.distributions['tension'], {
      confrontational: 0.1,
      'insufficient-context': 0.05,
      measured: 0.05,
      'personally-hostile': 0.8,
    })
  })

  it('returns undefined when any answer is missing, null, primitive, or non-choice', () => {
    const missing = validAnswers()
    delete (missing as Record<string, unknown>)['clarity']
    assert.equal(parseToneLabels(makeSuccess(missing)), undefined)

    const withNull = { ...validAnswers(), clarity: null }
    assert.equal(parseToneLabels(makeSuccess(withNull)), undefined)

    const withPrimitive = { ...validAnswers(), clarity: 'clear' }
    assert.equal(parseToneLabels(makeSuccess(withPrimitive)), undefined)

    const withNoul = {
      ...validAnswers(),
      clarity: { probability: 0.9, type: 'noul' },
    }
    assert.equal(parseToneLabels(makeSuccess(withNoul)), undefined)
  })

  it('returns undefined when probability distributions are invalid', () => {
    const wrongSum = validAnswers()
    wrongSum.clarity.probabilities = {
      ambiguous: 0.1,
      clear: 0.2,
      missing_context: 0.2,
    }
    assert.equal(parseToneLabels(makeSuccess(wrongSum)), undefined)

    const missingKey = validAnswers()
    missingKey.clarity.probabilities = {
      ambiguous: 0.5,
      clear: 0.5,
    } as unknown as typeof missingKey.clarity.probabilities
    assert.equal(parseToneLabels(makeSuccess(missingKey)), undefined)

    const unknownKey = validAnswers()
    unknownKey.clarity.probabilities = {
      ambiguous: 0.2,
      clear: 0.5,
      other: 0.3,
    } as unknown as typeof unknownKey.clarity.probabilities
    assert.equal(parseToneLabels(makeSuccess(unknownKey)), undefined)
  })
})
