import assert from 'node:assert/strict'
import test from 'node:test'

import type { CommentReviewReport } from '../../../../.vowen/scripts/comment-review/report.mts'
import { renderCommentReview } from '../../../../.vowen/scripts/comment-review/tui.mts'

function makeReport(
  exitReason: CommentReviewReport['exitReason'],
): CommentReviewReport {
  return {
    attempted: 1,
    cacheOutcome: 'enabled',
    calibrationStatus: 'observation',
    candidates: [],
    evaluated: 3,
    exitReason,
    schemaVersion: '1',
    scope: 'modified',
    skipped: 2,
    skippedReasons: {},
    usage: { input: 10, output: 5, unknownBillableAttempts: 0 },
  }
}

test('renderCommentReview renders complete and incomplete coverage summaries', () => {
  assert.equal(
    renderCommentReview(makeReport('complete')),
    ['Coverage: complete', 'Evaluated: 3', 'Skipped: 2', 'Candidates: 0'].join(
      '\n',
    ),
  )

  assert.equal(
    renderCommentReview(makeReport('partial')),
    [
      'Incomplete coverage: partial',
      'Evaluated: 3',
      'Skipped: 2',
      'Candidates: 0',
    ].join('\n'),
  )
})
