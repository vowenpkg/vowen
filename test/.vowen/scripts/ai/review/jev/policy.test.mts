import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { JEV_REVIEW_CHECKS } from '../../../../../../.vowen/scripts/ai/review/jev/catalog.mts'
import {
  JEV_REVIEW_POLICY,
  decideReview,
} from '../../../../../../.vowen/scripts/ai/review/jev/policy.mts'
import { reviewQuestionKey } from '../../../../../../.vowen/scripts/ai/review/jev/request.mts'
import type { ChoiceAnswer } from '../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

function makeAnswer(
  yes: number,
  no: number,
  insufficientContext: number,
): ChoiceAnswer<'yes' | 'no' | 'insufficient_context'> {
  return {
    type: 'choice',
    choice:
      yes >= no && yes >= insufficientContext
        ? 'yes'
        : no >= insufficientContext
          ? 'no'
          : 'insufficient_context',
    confidence: Math.max(yes, no, insufficientContext),
    probabilities: {
      yes,
      no,
      insufficient_context: insufficientContext,
    },
  }
}

function allClearAnswers(): Record<string, unknown> {
  const answers: Record<string, unknown> = {}
  for (const check of JEV_REVIEW_CHECKS) {
    answers[reviewQuestionKey(check.key)] = makeAnswer(0, 1, 0)
  }
  return answers
}

describe('JEV review policy', () => {
  it('exposes frozen thresholds and returns merge when all checks are clearly negative', () => {
    assert.equal(Object.isFrozen(JEV_REVIEW_POLICY), true)
    const answers = allClearAnswers()
    answers[reviewQuestionKey('merge-ready')] = makeAnswer(1, 0, 0)

    assert.deepEqual(decideReview(answers, {}), {
      notes: [],
      verdict: 'merge',
    })
  })

  it('flags malformed or missing answers based on check criticality', () => {
    const answers = allClearAnswers()
    delete answers[reviewQuestionKey('hardcoded-credential')]
    answers[reviewQuestionKey('debug-residue')] = {
      type: 'noul',
      probability: 1,
    }
    answers[reviewQuestionKey('adds-tests')] = null

    const criticalMalformed = decideReview(answers, {})
    assert.equal(criticalMalformed.verdict, 'security-review')
    assert.ok(
      criticalMalformed.notes.includes(
        'hardcoded-credential: malformed or missing result',
      ),
    )
    assert.ok(
      criticalMalformed.notes.includes(
        'debug-residue: malformed or missing result',
      ),
    )
    assert.ok(
      criticalMalformed.notes.includes(
        'adds-tests: malformed or missing result',
      ),
    )

    const nonCriticalOnly = allClearAnswers()
    nonCriticalOnly[reviewQuestionKey('debug-residue')] = 'invalid'
    assert.deepEqual(decideReview(nonCriticalOnly, {}), {
      notes: ['debug-residue: malformed or missing result'],
      verdict: 'needs-review',
    })
  })

  it('escalates critical checks to security-review without corroboration and block with corroboration', () => {
    const answers = allClearAnswers()
    answers[reviewQuestionKey('hardcoded-credential')] = makeAnswer(
      0.95,
      0.05,
      0,
    )

    const uncorroborated = decideReview(answers, {})
    assert.deepEqual(uncorroborated, {
      notes: ['hardcoded-credential: high probability'],
      verdict: 'security-review',
    })

    const corroborated = decideReview(answers, { 'secret-scan': true })
    assert.deepEqual(corroborated, {
      notes: ['hardcoded-credential: high probability with evidence'],
      verdict: 'block',
    })
  })

  it('routes uncertain security and non-security checks appropriately', () => {
    const nonSecurity = allClearAnswers()
    nonSecurity[reviewQuestionKey('debug-residue')] = makeAnswer(0.5, 0.5, 0)
    assert.deepEqual(decideReview(nonSecurity, {}), {
      notes: ['debug-residue: uncertain'],
      verdict: 'needs-review',
    })

    const security = allClearAnswers()
    security[reviewQuestionKey('authentication-change')] = makeAnswer(
      0.1,
      0.4,
      0.5,
    )
    assert.deepEqual(decideReview(security, {}), {
      notes: ['authentication-change: uncertain'],
      verdict: 'security-review',
    })
  })

  it('routes review leads for normal and high criticality checks and preserves highest verdict', () => {
    const normalLead = allClearAnswers()
    normalLead[reviewQuestionKey('debug-residue')] = makeAnswer(0.85, 0.15, 0)
    assert.deepEqual(decideReview(normalLead, {}), {
      notes: ['debug-residue: review lead'],
      verdict: 'nits',
    })

    const combined = allClearAnswers()
    combined[reviewQuestionKey('hardcoded-credential')] = makeAnswer(
      0.95,
      0.05,
      0,
    )
    combined[reviewQuestionKey('weakens-tests')] = makeAnswer(0.85, 0.15, 0)
    combined[reviewQuestionKey('debug-residue')] = makeAnswer(0.85, 0.15, 0)

    const result = decideReview(combined, { 'secret-scan': true })
    assert.equal(result.verdict, 'block')
    assert.deepEqual(result.notes, [
      'hardcoded-credential: high probability with evidence',
      'weakens-tests: review lead',
      'debug-residue: review lead',
    ])
  })
})
