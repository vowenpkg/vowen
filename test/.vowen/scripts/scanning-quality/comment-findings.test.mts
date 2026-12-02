import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { CommentCandidate } from '../../../../.vowen/scripts/comment-review/types.mts'
import { commentCandidateToFinding } from '../../../../.vowen/scripts/scanning-quality/comment-findings.mts'

function makeCandidate(
  overrides: Partial<CommentCandidate> = {},
): CommentCandidate {
  return {
    accuracy: 'contradicted',
    contradictionProbability: 0.95,
    evidence: ['code returns false, comment says true'],
    sufficientContextProbability: 0.95,
    unit: {
      attachment: 'declaration',
      column: 1,
      endColumn: 20,
      endLine: 10,
      endOffset: 100,
      extraction: 'ast',
      kind: 'line',
      language: 'ts',
      line: 10,
      offset: 80,
      path: 'src/example.ts',
      protected: false,
      snapshotHash: 'abc123',
      text: '// always returns true',
    },
    usefulness: 'adds-context',
    usefulnessProbability: 0.8,
    verified: true,
    ...overrides,
  }
}

describe('commentCandidateToFinding', () => {
  it('returns a low-severity QualityFinding when verified contradiction meets thresholds', () => {
    const candidate = makeCandidate({
      contradictionProbability: 0.9,
      sufficientContextProbability: 0.9,
    })

    assert.deepEqual(commentCandidateToFinding(candidate), {
      file: 'src/example.ts',
      issue: 'A verified code contradiction makes this comment inaccurate.',
      line: 10,
      severity: 'low',
    })
  })

  it('returns undefined when candidate is not verified', () => {
    assert.equal(
      commentCandidateToFinding(makeCandidate({ verified: false })),
      undefined,
    )
  })

  it('returns undefined when accuracy is not contradicted', () => {
    assert.equal(
      commentCandidateToFinding(makeCandidate({ accuracy: 'supported' })),
      undefined,
    )
    assert.equal(
      commentCandidateToFinding(
        makeCandidate({ accuracy: 'insufficient-context' }),
      ),
      undefined,
    )
    assert.equal(
      commentCandidateToFinding(makeCandidate({ accuracy: 'not-checkable' })),
      undefined,
    )
  })

  it('returns undefined when contradictionProbability is below 0.9', () => {
    assert.equal(
      commentCandidateToFinding(
        makeCandidate({ contradictionProbability: 0.899 }),
      ),
      undefined,
    )
  })

  it('returns undefined when sufficientContextProbability is below 0.9', () => {
    assert.equal(
      commentCandidateToFinding(
        makeCandidate({ sufficientContextProbability: 0.899 }),
      ),
      undefined,
    )
  })
})
