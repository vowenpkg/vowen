import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  JUDGMENT_COMPACTION_MAX_STATE_BYTES,
  JUDGMENT_DEFAULT_COOLDOWN_MS,
  JUDGMENT_MAX_COOLDOWN_MS,
  JUDGMENT_MODEL,
  JUDGMENT_PROFILES,
  JUDGMENT_RESPONSE_LIMIT_BYTES,
  JUDGMENT_ROUNDING_TOLERANCE,
} from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'

describe('typed-judgment policy', () => {
  it('exports expected profile definitions and frozen map', () => {
    assert.equal(Object.isFrozen(JUDGMENT_PROFILES), true)
    assert.deepEqual(Object.keys(JUDGMENT_PROFILES).toSorted(), [
      'compaction-v1',
      'explicit-v1',
      'hook-v1',
      'routing-v1',
    ])

    assert.equal(JUDGMENT_COMPACTION_MAX_STATE_BYTES, 320 * 1024)
    assert.deepEqual(JUDGMENT_PROFILES['compaction-v1'], {
      deadlineMs: 10_000,
      maxAttempts: 1,
      maxQuestions: 64,
      maxStateBytes: 320 * 1024,
    })
    assert.deepEqual(JUDGMENT_PROFILES['explicit-v1'], {
      deadlineMs: 10_000,
      maxAttempts: 1,
      maxQuestions: 16,
      maxStateBytes: 64 * 1024,
    })
    assert.deepEqual(JUDGMENT_PROFILES['hook-v1'], {
      deadlineMs: 750,
      maxAttempts: 1,
      maxQuestions: 16,
      maxStateBytes: 16 * 1024,
    })
    assert.deepEqual(JUDGMENT_PROFILES['routing-v1'], {
      deadlineMs: 1500,
      maxAttempts: 1,
      maxQuestions: 16,
      maxStateBytes: 16 * 1024,
    })
  })

  it('exports expected model, cooldown, and response limits', () => {
    assert.equal(JUDGMENT_MODEL, 'jev-1.13.0')
    assert.equal(JUDGMENT_DEFAULT_COOLDOWN_MS, 30_000)
    assert.equal(JUDGMENT_MAX_COOLDOWN_MS, 24 * 60 * 60 * 1000)
    assert.equal(JUDGMENT_RESPONSE_LIMIT_BYTES, 1024 * 1024)
    assert.equal(JUDGMENT_ROUNDING_TOLERANCE, 0.01)
  })
})
