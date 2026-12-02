import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PROBABILITY_SUM_TOLERANCE,
  probabilityFor,
  validDistribution,
  type ReviewUnavailable,
} from '../../../../../../.vowen/scripts/ai/review/jev/types.mts'
import type { ChoiceAnswer } from '../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

function makeChoice(
  probabilities: Readonly<Record<string, number>>,
  choice = 'yes',
): ChoiceAnswer {
  return {
    choice,
    confidence: 0.9,
    probabilities,
    type: 'choice',
  }
}

describe('ai/review/jev/types', () => {
  it('exports the probability sum tolerance and ReviewUnavailable shape', () => {
    assert.equal(PROBABILITY_SUM_TOLERANCE, 0.01)
    const unavailable: ReviewUnavailable = {
      reason: 'provider-unavailable',
      status: 'unavailable',
    }
    assert.equal(unavailable.status, 'unavailable')
  })

  it('extracts valid bounded finite probabilities and rejects invalid entries', () => {
    assert.equal(probabilityFor(undefined, 'yes'), undefined)

    const answer = makeChoice({
      excess: 1.01,
      inf: Number.POSITIVE_INFINITY,
      nan: Number.NaN,
      neg: -0.01,
      nonNum: '0.5' as unknown as number,
      one: 1,
      valid: 0.25,
      zero: 0,
    })

    assert.equal(probabilityFor(answer, 'missing'), undefined)
    assert.equal(probabilityFor(answer, 'nonNum'), undefined)
    assert.equal(probabilityFor(answer, 'nan'), undefined)
    assert.equal(probabilityFor(answer, 'inf'), undefined)
    assert.equal(probabilityFor(answer, 'neg'), undefined)
    assert.equal(probabilityFor(answer, 'excess'), undefined)
    assert.equal(probabilityFor(answer, 'zero'), 0)
    assert.equal(probabilityFor(answer, 'valid'), 0.25)
    assert.equal(probabilityFor(answer, 'one'), 1)
  })

  it('validates complete distributions within tolerance and rejects malformed ones', () => {
    const labels = ['yes', 'no', 'insufficient_context'] as const

    assert.equal(validDistribution(undefined, labels), false)
    assert.equal(
      validDistribution(makeChoice({ no: 0.5, yes: 0.5 }), labels),
      false,
    )
    assert.equal(
      validDistribution(makeChoice({ no: 0.5, other: 0.3, yes: 0.2 }), labels),
      false,
    )
    assert.equal(
      validDistribution(
        makeChoice({ insufficient_context: -0.1, no: 0.6, yes: 0.5 }),
        labels,
      ),
      false,
    )
    assert.equal(
      validDistribution(
        makeChoice({ insufficient_context: 0.1, no: 0.3, yes: 0.6 }),
        labels,
      ),
      true,
    )
    assert.equal(
      validDistribution(
        makeChoice({ insufficient_context: 0.105, no: 0.3, yes: 0.6 }),
        labels,
      ),
      true,
    )
    assert.equal(
      validDistribution(
        makeChoice({ insufficient_context: 0.2, no: 0.3, yes: 0.6 }),
        labels,
      ),
      false,
    )
    assert.equal(
      validDistribution(
        makeChoice({ insufficient_context: 0.05, no: 0.3, yes: 0.6 }),
        labels,
      ),
      false,
    )
  })
})
