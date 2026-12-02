import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { decideReview as decideFromDecision } from '../../../../../../.vowen/scripts/ai/review/jev/decision.mts'
import { decideReview as decideFromPolicy } from '../../../../../../.vowen/scripts/ai/review/jev/policy.mts'

describe('decision barrel', () => {
  it('re-exports decideReview from policy', () => {
    assert.equal(decideFromDecision, decideFromPolicy)
  })
})
