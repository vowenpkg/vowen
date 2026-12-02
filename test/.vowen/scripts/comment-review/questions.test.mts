import assert from 'node:assert/strict'
import test from 'node:test'

import type { CommentEvidence } from '../../../../.vowen/scripts/comment-review/context.mts'
import {
  COMMENT_ACCURACY_CRITERIA,
  COMMENT_CONTEXT_CRITERIA,
  COMMENT_REVIEW_REVISION,
  COMMENT_USEFULNESS_CRITERIA,
  commentEvidenceQuestionKey,
  commentEvidenceQuestions,
  commentQuestions,
} from '../../../../.vowen/scripts/comment-review/questions.mts'
import type { CommentUnit } from '../../../../.vowen/scripts/comment-review/types.mts'

function makeUnit(overrides: Partial<CommentUnit> = {}): CommentUnit {
  return {
    attachment: 'statement',
    column: 1,
    endColumn: 24,
    endLine: 1,
    endOffset: 24,
    extraction: 'ast',
    kind: 'line',
    language: 'typescript',
    line: 1,
    offset: 0,
    path: 'src/sample.ts',
    protected: false,
    snapshotHash: 'hash-1',
    text: '// Cache TTL is 5 seconds',
    ...overrides,
  }
}

test('commentQuestions builds explicit-v1 judgment payload with null prototype', () => {
  const unit = makeUnit()
  const evidence: readonly CommentEvidence[] = [
    { id: 'L1', text: '// Cache TTL is 5 seconds' },
    { id: 'L2', text: 'const ttlMs = 5000' },
  ]

  const payload = commentQuestions(unit, evidence)

  assert.equal(Object.getPrototypeOf(payload), null)
  assert.equal(payload.profile, 'explicit-v1')
  assert.equal(payload.provenance, 'explicit')
  assert.equal(payload.revision, COMMENT_REVIEW_REVISION)
  assert.equal(COMMENT_REVIEW_REVISION, 'vowen_comment_review_v1')
  assert.deepEqual(payload.state, { comment: unit.text, evidence })

  assert.equal(payload.questions.accuracy.type, 'choice')
  assert.deepEqual(
    { ...payload.questions.accuracy.criteria },
    COMMENT_ACCURACY_CRITERIA,
  )
  assert.deepEqual(payload.questions.accuracy.statePaths, [
    'comment',
    'evidence',
  ])

  assert.equal(payload.questions.context.type, 'choice')
  assert.deepEqual(
    { ...payload.questions.context.criteria },
    COMMENT_CONTEXT_CRITERIA,
  )
  assert.deepEqual(payload.questions.context.statePaths, ['evidence'])

  assert.equal(payload.questions.usefulness.type, 'choice')
  assert.deepEqual(
    { ...payload.questions.usefulness.criteria },
    COMMENT_USEFULNESS_CRITERIA,
  )
  assert.deepEqual(payload.questions.usefulness.statePaths, [
    'comment',
    'evidence',
  ])
})

test('commentEvidenceQuestionKey formats indexed keys', () => {
  assert.equal(commentEvidenceQuestionKey(0), 'evidence_0')
  assert.equal(commentEvidenceQuestionKey(3), 'evidence_3')
})

test('commentEvidenceQuestions builds per-evidence choice questions', () => {
  const evidence: readonly CommentEvidence[] = [
    { id: 'L10', text: 'return false' },
    { id: 'L11', text: 'return true' },
  ]

  const payload = commentEvidenceQuestions(evidence)

  assert.equal(Object.getPrototypeOf(payload), null)
  assert.equal(payload.profile, 'explicit-v1')
  assert.equal(payload.provenance, 'explicit')
  assert.equal(payload.revision, 'vowen_comment_evidence_v1')
  assert.deepEqual(payload.state, { evidence })

  assert.deepEqual(Object.keys(payload.questions), ['evidence_0', 'evidence_1'])
  assert.match(
    payload.questions['evidence_0']!.instructions,
    /state\.evidence\.0 \(L10\)/,
  )
  assert.deepEqual(payload.questions['evidence_0']!.statePaths, ['evidence.0'])
  assert.deepEqual(Object.keys(payload.questions['evidence_0']!.criteria), [
    'insufficient_context',
    'no',
    'yes',
  ])
  assert.match(
    payload.questions['evidence_1']!.instructions,
    /state\.evidence\.1 \(L11\)/,
  )
  assert.deepEqual(payload.questions['evidence_1']!.statePaths, ['evidence.1'])

  const empty = commentEvidenceQuestions([])
  assert.deepEqual(empty.questions, {})
  assert.deepEqual(empty.state, { evidence: [] })
})
