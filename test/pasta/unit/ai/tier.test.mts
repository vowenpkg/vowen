/**
 * @file Tests for ai/tier — the canonical model + effort ladder orchestrators
 *   share so the mapping lives in one place.
 */

import { describe, expect, it } from 'vitest'

import {
  AI_TIER,
  tierToSpawn,
} from '../../../../packages/pasta/src/ai/tier.mts'

import type { AiTier } from '../../../../packages/pasta/src/ai/tier.mts'

const CLAUDE_TIERS: readonly AiTier[] = ['haiku', 'sonnet', 'opus', 'fable']

describe('AI_TIER', () => {
  it('maps each tier to a model + effort', () => {
    expect(AI_TIER.nano.model).toBe(
      'accounts/fireworks/models/deepseek-v4-flash',
    )
    expect(AI_TIER.nano.effort).toBe('low')
    for (let i = 0, { length } = CLAUDE_TIERS; i < length; i += 1) {
      const tier = CLAUDE_TIERS[i]!
      expect(AI_TIER[tier].model).toMatch(/^claude-/)
      expect(AI_TIER[tier].effort).toBeDefined()
    }
  })

  it('pins the documented model + effort per tier', () => {
    expect(AI_TIER.nano).toStrictEqual({
      effort: 'low',
      model: 'accounts/fireworks/models/deepseek-v4-flash',
    })
    expect(AI_TIER.haiku).toStrictEqual({
      effort: 'low',
      model: 'claude-haiku-4-5',
    })
    expect(AI_TIER.sonnet).toStrictEqual({
      effort: 'medium',
      model: 'claude-sonnet-4-6',
    })
    expect(AI_TIER.opus).toStrictEqual({
      effort: 'high',
      model: 'claude-opus-4-8',
    })
    expect(AI_TIER.fable).toStrictEqual({
      effort: 'xhigh',
      model: 'claude-fable-5',
    })
  })

  it('effort escalates with the tier (low → medium → high → xhigh)', () => {
    const rank = { low: 0, medium: 1, high: 2, xhigh: 3 } as const
    // Capture each tier's effort rank into a local so the matcher argument is
    // a plain number, not a src-member-expression (no-src-import-in-test-expect).
    const nanoRank = rank[AI_TIER.nano.effort as keyof typeof rank]
    const haikuRank = rank[AI_TIER.haiku.effort as keyof typeof rank]
    const sonnetRank = rank[AI_TIER.sonnet.effort as keyof typeof rank]
    const opusRank = rank[AI_TIER.opus.effort as keyof typeof rank]
    const fableRank = rank[AI_TIER.fable.effort as keyof typeof rank]
    expect(nanoRank).toBeLessThanOrEqual(haikuRank)
    expect(haikuRank).toBeLessThan(sonnetRank)
    expect(sonnetRank).toBeLessThan(opusRank)
    expect(opusRank).toBeLessThan(fableRank)
  })
})

describe('tierToSpawn', () => {
  // Expected values are LITERALS, not built from AI_TIER — a test must not
  // validate src against itself (no-src-import-in-test-expect).
  it('returns the tier row for a known tier', () => {
    expect(tierToSpawn('nano')).toStrictEqual({
      effort: 'low',
      model: 'accounts/fireworks/models/deepseek-v4-flash',
    })
    expect(tierToSpawn('opus')).toStrictEqual({
      effort: 'high',
      model: 'claude-opus-4-8',
    })
  })

  it('falls back to haiku floor for an unknown label', () => {
    expect(tierToSpawn('bogus' as AiTier)).toStrictEqual({
      effort: 'low',
      model: 'claude-haiku-4-5',
    })
  })
})
