import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { CLASSIFIER_IDS } from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import type { ClassifierId } from '../../../../../.vowen/scripts/ai/classifiers/types.mts'

describe('classifiers/types', () => {
  it('exports the canonical classifier identifiers in deterministic order', () => {
    const expected: readonly ClassifierId[] = [
      'browser-advice',
      'comment-accuracy',
      'comment-usefulness',
      'compaction',
      'event-routing',
      'model-routing',
      'pr-review',
      'tone',
    ]
    assert.deepEqual(CLASSIFIER_IDS, expected)
    assert.equal(new Set(CLASSIFIER_IDS).size, CLASSIFIER_IDS.length)
  })
})
