import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CodifySurface } from '../../../../.vowen/scripts/ai-codify/codify-guidance.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const AI_DIR_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('../ai/') && specifier.endsWith('.mjs')) {
      const target = `${specifier.slice('../ai/'.length, -'.mjs'.length)}.mts`
      return {
        shortCircuit: true,
        url: new URL(target, AI_DIR_URL).href,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { AI_TIER } = await import('../../../../.vowen/scripts/ai/tier.mts')
const {
  CODIFY_SURFACES,
  SURFACE_GUIDANCE,
  SURFACE_TIER,
  TIER_EFFORT,
  TIER_MODEL,
  tierFor,
} = await import('../../../../.vowen/scripts/ai-codify/codify-guidance.mts')

describe('codify-guidance', () => {
  it('defines matching null-prototype surface tables for every CODIFY_SURFACES member', () => {
    assert.deepEqual(
      [...CODIFY_SURFACES],
      ['agents-doc', 'check', 'hook-guard', 'hook-nudge', 'lint-rule'],
    )
    assert.equal(Object.getPrototypeOf(SURFACE_TIER), null)
    assert.equal(Object.getPrototypeOf(TIER_MODEL), null)
    assert.equal(Object.getPrototypeOf(TIER_EFFORT), null)
    assert.equal(Object.getPrototypeOf(SURFACE_GUIDANCE), null)

    for (const surface of CODIFY_SURFACES) {
      assert.ok(Object.hasOwn(SURFACE_TIER, surface))
      assert.ok(Object.hasOwn(SURFACE_GUIDANCE, surface))
      assert.ok(SURFACE_GUIDANCE[surface].length > 0)
    }
  })

  it('derives TIER_MODEL and TIER_EFFORT directly from AI_TIER', () => {
    assert.equal(TIER_MODEL.haiku, AI_TIER.haiku.model)
    assert.equal(TIER_MODEL.sonnet, AI_TIER.sonnet.model)
    assert.equal(TIER_MODEL.opus, AI_TIER.opus.model)
    assert.equal(TIER_EFFORT.haiku, AI_TIER.haiku.effort)
    assert.equal(TIER_EFFORT.sonnet, AI_TIER.sonnet.effort)
    assert.equal(TIER_EFFORT.opus, AI_TIER.opus.effort)
  })

  it('resolves known surfaces and falls back to sonnet for unknown or prototype keys', () => {
    assert.deepEqual(tierFor('agents-doc'), {
      effort: AI_TIER.sonnet.effort,
      model: AI_TIER.sonnet.model,
      tier: 'sonnet',
    })
    assert.deepEqual(tierFor('check'), {
      effort: AI_TIER.sonnet.effort,
      model: AI_TIER.sonnet.model,
      tier: 'sonnet',
    })
    assert.deepEqual(tierFor('hook-guard'), {
      effort: AI_TIER.opus.effort,
      model: AI_TIER.opus.model,
      tier: 'opus',
    })
    assert.deepEqual(tierFor('hook-nudge'), {
      effort: AI_TIER.opus.effort,
      model: AI_TIER.opus.model,
      tier: 'opus',
    })
    assert.deepEqual(tierFor('lint-rule'), {
      effort: AI_TIER.opus.effort,
      model: AI_TIER.opus.model,
      tier: 'opus',
    })

    assert.deepEqual(tierFor('unknown' as CodifySurface), {
      effort: AI_TIER.sonnet.effort,
      model: AI_TIER.sonnet.model,
      tier: 'sonnet',
    })
    assert.deepEqual(tierFor('toString' as CodifySurface), {
      effort: AI_TIER.sonnet.effort,
      model: AI_TIER.sonnet.model,
      tier: 'sonnet',
    })
  })

  it('provides distinct authoring guidance per surface', () => {
    assert.match(SURFACE_GUIDANCE['agents-doc'], /codify-rule\.mts/)
    assert.match(SURFACE_GUIDANCE.check, /\.vowen\/scripts\/check\//)
    assert.match(SURFACE_GUIDANCE['hook-guard'], /BLOCKING hook/)
    assert.match(SURFACE_GUIDANCE['hook-nudge'], /NON-BLOCKING hook/)
    assert.match(SURFACE_GUIDANCE['lint-rule'], /oxlint rule/)
  })
})
