import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CLAUDE_TARGET,
  isModelTargetId,
  MODEL_TARGETS,
} from '../../../../../.vowen/scripts/ai/model/target-ids.mts'
import { GAUGE_PROVIDERS } from '../../../../../.vowen/scripts/spend/offload.mts'

describe('model-target-ids', () => {
  it('exports CLAUDE_TARGET and MODEL_TARGETS with claude followed by gauge providers', () => {
    assert.equal(CLAUDE_TARGET, 'claude')
    assert.deepEqual(MODEL_TARGETS, ['claude', ...GAUGE_PROVIDERS])
  })

  it('accepts every target in MODEL_TARGETS and rejects other strings', () => {
    for (const target of MODEL_TARGETS) {
      assert.equal(isModelTargetId(target), true)
    }

    for (const invalid of [
      '',
      'anthropic',
      'odai',
      'fireworks',
      'CLAUDE',
      'claude ',
    ]) {
      assert.equal(isModelTargetId(invalid), false)
    }
  })
})
