import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CLAUDE_TARGET,
  MODEL_TARGETS,
  isModelTargetId,
} from '../../../.vowen/scripts/ai/model/target-ids.mts'

describe('AI model target identifiers', () => {
  it('includes Claude and every configured gauge provider exactly once', () => {
    assert.equal(MODEL_TARGETS[0], CLAUDE_TARGET)
    assert.equal(new Set(MODEL_TARGETS).size, MODEL_TARGETS.length)
    for (const target of MODEL_TARGETS) {
      assert.equal(isModelTargetId(target), true)
    }
  })

  it('rejects unknown and empty target identifiers', () => {
    assert.equal(isModelTargetId(''), false)
    assert.equal(isModelTargetId('unknown-provider'), false)
  })
})
