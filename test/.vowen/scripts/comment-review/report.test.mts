import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatCommentReviewReport,
  type CommentReviewReport,
} from '../../../../.vowen/scripts/comment-review/report.mts'

test('formatCommentReviewReport pretty-prints report JSON with 2-space indent', () => {
  const report: CommentReviewReport = {
    attempted: 2,
    cacheOutcome: 'enabled',
    calibrationStatus: 'observation',
    candidates: [
      {
        accuracy: 'supported',
        contradictionProbability: 0.05,
        evidence: [],
        model: 'jev-1.13.0',
        sufficientContextProbability: 0.92,
        unit: {
          attachment: 'statement',
          column: 1,
          endColumn: 15,
          endLine: 1,
          endOffset: 15,
          extraction: 'ast',
          kind: 'line',
          language: 'typescript',
          line: 1,
          offset: 0,
          path: 'src/a.ts',
          protected: false,
          snapshotHash: 'snap-1',
          text: '// Check bounds',
        },
        usefulness: 'adds-context',
        usefulnessProbability: 0.85,
        usage: { input: 50, output: 10 },
        verified: false,
      },
    ],
    evaluated: 1,
    exitReason: 'complete',
    model: 'jev-1.13.0',
    schemaVersion: '1',
    scope: '--staged --send',
    skipped: 0,
    skippedReasons: {},
    usage: {
      input: 50,
      output: 10,
      unknownBillableAttempts: 0,
    },
  }

  const formatted = formatCommentReviewReport(report)
  assert.equal(formatted, JSON.stringify(report, undefined, 2))
  assert.deepEqual(JSON.parse(formatted), report)
})
