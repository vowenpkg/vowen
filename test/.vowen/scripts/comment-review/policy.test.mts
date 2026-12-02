import assert from 'node:assert/strict'
import test from 'node:test'

import {
  actionableCommentCandidate,
  COMMENT_REVIEW_POLICY,
  lowPriorityRedundancy,
} from '../../../../.vowen/scripts/comment-review/policy.mts'
import type { CommentCandidate } from '../../../../.vowen/scripts/comment-review/types.mts'

function makeCandidate(
  overrides?: Partial<CommentCandidate> & { readonly protected?: boolean },
): CommentCandidate {
  const isProtected = overrides?.protected ?? false
  return {
    accuracy: 'contradicted',
    contradictionProbability: COMMENT_REVIEW_POLICY.contradiction,
    evidence: ['L1'],
    sufficientContextProbability: COMMENT_REVIEW_POLICY.context,
    unit: {
      attachment: 'declaration',
      column: 1,
      endColumn: 10,
      endLine: 1,
      endOffset: 10,
      extraction: 'ast',
      kind: 'line',
      language: 'typescript',
      line: 1,
      offset: 0,
      path: 'file.ts',
      protected: isProtected,
      snapshotHash: 'hash',
      text: 'sample',
    },
    usefulness: 'restates-code',
    usefulnessProbability: COMMENT_REVIEW_POLICY.redundancy,
    verified: true,
    ...overrides,
  }
}

test('COMMENT_REVIEW_POLICY exposes frozen probability thresholds', () => {
  assert.equal(Object.isFrozen(COMMENT_REVIEW_POLICY), true)
  assert.deepEqual(COMMENT_REVIEW_POLICY, {
    context: 0.9,
    contradiction: 0.9,
    redundancy: 0.95,
  })
})

test('actionableCommentCandidate enforces protected, accuracy, and probability thresholds', () => {
  assert.equal(actionableCommentCandidate(makeCandidate()), true)
  assert.equal(
    actionableCommentCandidate(makeCandidate({ protected: true })),
    false,
  )
  assert.equal(
    actionableCommentCandidate(makeCandidate({ accuracy: 'supported' })),
    false,
  )
  assert.equal(
    actionableCommentCandidate(
      makeCandidate({ contradictionProbability: 0.899 }),
    ),
    false,
  )
  assert.equal(
    actionableCommentCandidate(
      makeCandidate({ sufficientContextProbability: 0.899 }),
    ),
    false,
  )
})

test('lowPriorityRedundancy enforces protected, usefulness, and probability thresholds', () => {
  assert.equal(lowPriorityRedundancy(makeCandidate()), true)
  assert.equal(lowPriorityRedundancy(makeCandidate({ protected: true })), false)
  assert.equal(
    lowPriorityRedundancy(makeCandidate({ usefulness: 'adds-context' })),
    false,
  )
  assert.equal(
    lowPriorityRedundancy(makeCandidate({ usefulnessProbability: 0.949 })),
    false,
  )
})
