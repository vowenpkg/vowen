import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  CommentAccuracy,
  CommentCandidate,
  CommentUnit,
  CommentUsefulness,
} from '../../../../.vowen/scripts/comment-review/types.mts'

test('comment-review types module loads and supports unit and candidate shapes', async () => {
  const mod =
    await import('../../../../.vowen/scripts/comment-review/types.mts')
  assert.equal(typeof mod, 'object')

  const accuracyValues: readonly CommentAccuracy[] = [
    'contradicted',
    'insufficient-context',
    'not-checkable',
    'supported',
  ]
  const usefulnessValues: readonly CommentUsefulness[] = [
    'adds-context',
    'required-metadata',
    'restates-code',
    'uncertain',
  ]

  const unit: CommentUnit = {
    attachment: 'declaration',
    column: 1,
    endColumn: 20,
    endLine: 3,
    endOffset: 42,
    extraction: 'ast',
    kind: 'doc',
    language: 'typescript',
    line: 1,
    offset: 0,
    path: 'src/example.ts',
    protected: false,
    snapshotHash: 'abc123',
    symbol: 'exampleFn',
    text: '// Returns true when ready.',
  }

  const candidate: CommentCandidate = {
    accuracy: accuracyValues[0]!,
    contradictionProbability: 0.91,
    evidence: ['L2', 'L3'],
    model: 'jev-1.13.0',
    sufficientContextProbability: 0.95,
    unit,
    usefulness: usefulnessValues[0]!,
    usefulnessProbability: 0.88,
    usage: { input: 100, output: 20 },
    verified: true,
  }

  assert.equal(candidate.unit.symbol, 'exampleFn')
  assert.equal(candidate.accuracy, 'contradicted')
  assert.equal(candidate.usefulness, 'adds-context')
  assert.equal(accuracyValues.length, 4)
  assert.equal(usefulnessValues.length, 4)
})
