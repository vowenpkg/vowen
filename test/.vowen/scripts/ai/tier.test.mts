import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AI_TIER, tierToSpawn } from '../../../../.vowen/scripts/ai/tier.mts'
import type { AiTier } from '../../../../.vowen/scripts/ai/tier.mts'

describe('tier', () => {
  it('defines canonical null-prototype AI_TIER mappings', () => {
    assert.equal(Object.getPrototypeOf(AI_TIER), null)
    assert.deepEqual(AI_TIER.nano, {
      effort: 'low',
      model: 'accounts/fireworks/models/deepseek-v4-flash',
    })
    assert.deepEqual(AI_TIER.haiku, {
      effort: 'low',
      model: 'claude-haiku-4-5',
    })
    assert.deepEqual(AI_TIER.sonnet, {
      effort: 'medium',
      model: 'claude-sonnet-4-6',
    })
    assert.deepEqual(AI_TIER.opus, {
      effort: 'high',
      model: 'claude-opus-4-8',
    })
    assert.deepEqual(AI_TIER.fable, {
      effort: 'xhigh',
      model: 'claude-fable-5',
    })
  })

  it('resolves known tiers and falls back to haiku for unknown or prototype keys', () => {
    assert.equal(tierToSpawn('nano'), AI_TIER.nano)
    assert.equal(tierToSpawn('haiku'), AI_TIER.haiku)
    assert.equal(tierToSpawn('sonnet'), AI_TIER.sonnet)
    assert.equal(tierToSpawn('opus'), AI_TIER.opus)
    assert.equal(tierToSpawn('fable'), AI_TIER.fable)

    assert.equal(tierToSpawn('unknown' as AiTier), AI_TIER.haiku)
    assert.equal(tierToSpawn('toString' as AiTier), AI_TIER.haiku)
  })
})
