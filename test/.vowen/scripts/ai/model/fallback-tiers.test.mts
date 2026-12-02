import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ANTHROPIC_FAMILY_MODEL_ID,
  anthropicFamilyOf,
  managedModelValues,
  tiersFor,
} from '../../../../../.vowen/scripts/ai/model/fallback-tiers.mts'
import type { TierSpec } from '../../../../../.vowen/scripts/ai/model/fallback-tiers.mts'

describe('model-fallback-tiers', () => {
  it('maps Anthropic family aliases and catalog ids case-insensitively', () => {
    assert.deepEqual(ANTHROPIC_FAMILY_MODEL_ID, {
      fable: 'claude-fable-5',
      haiku: 'claude-haiku-4-5-20251001',
      opus: 'claude-opus-5',
      sonnet: 'claude-sonnet-5',
    })

    for (const [family, catalogId] of Object.entries(
      ANTHROPIC_FAMILY_MODEL_ID,
    )) {
      assert.equal(anthropicFamilyOf(family), family)
      assert.equal(anthropicFamilyOf(family.toUpperCase()), family)
      assert.equal(anthropicFamilyOf(catalogId), family)
      assert.equal(anthropicFamilyOf(catalogId.toUpperCase()), family)
    }

    assert.equal(anthropicFamilyOf('claude-sonnet-4-6'), 'sonnet')
    assert.equal(anthropicFamilyOf('gpt-6-luna'), undefined)
    assert.equal(anthropicFamilyOf('deepseek-v4-flash'), undefined)
    assert.equal(anthropicFamilyOf(''), undefined)
  })

  it('builds the five managed tiers with ranked fireworks, balancer, and anthropic rungs', () => {
    const tiers = tiersFor()
    assert.deepEqual(
      tiers.map(tier => tier.env),
      [
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
        'ANTHROPIC_DEFAULT_FABLE_MODEL',
        'CLAUDE_CODE_SUBAGENT_MODEL',
      ],
    )

    const opus = tiers[0]!
    assert.equal(opus.nameEnv, 'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME')
    assert.equal(opus.descEnv, 'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION')
    assert.deepEqual(
      opus.rungs.map(rung => [rung.provider, rung.needs, rung.model]),
      [
        ['fireworks', 'credential', 'glm-fast-latest[1m]'],
        ['synthetic', 'credential', 'claude-opus-5'],
        ['openai', 'server', 'claude-opus-5'],
        ['odai', 'server', 'claude-opus-5'],
        ['anthropic', 'none', 'claude-opus-5'],
      ],
    )
    assert.equal(opus.rungs[0]!.display.name, 'GLM 5.2 Fast (Latest)')
    assert.match(opus.rungs[0]!.display.description, /GLM 5\.2 Fast/)
    assert.equal(opus.rungs[1]!.display.name, 'opus via Synthetic')
    assert.match(opus.rungs[1]!.display.description, /Synthetic/)
    assert.equal(opus.rungs[2]!.display.name, 'opus via OpenAI (codex-shim)')
    assert.equal(opus.rungs[3]!.display.name, 'opus via odai (on-device)')
    assert.equal(opus.rungs[4]!.display.name, 'opus (Anthropic direct)')
    assert.match(opus.rungs[4]!.display.description, /Anthropic native/)

    const haiku = tiers[2]!
    assert.deepEqual(
      haiku.rungs.slice(0, 2).map(rung => [rung.model, rung.display.name]),
      [
        ['deepseek-v4-flash', 'DeepSeek V4 Flash'],
        ['glm-fast-latest[1m]', 'GLM 5.2 Fast (Latest)'],
      ],
    )

    const subagent = tiers[4]!
    assert.equal(subagent.nameEnv, undefined)
    assert.equal(subagent.descEnv, undefined)
    assert.equal(subagent.rungs[0]!.model, 'deepseek-v4-flash')
    assert.equal(subagent.rungs[2]!.model, 'claude-haiku-4-5-20251001')
    assert.equal(subagent.rungs[5]!.display.name, 'haiku (Anthropic direct)')
  })

  it('collects all managed model ids and bare Anthropic family aliases', () => {
    const managed = managedModelValues(tiersFor())
    for (const expected of [
      'glm-fast-latest[1m]',
      'deepseek-v4-flash',
      'claude-fable-5',
      'claude-haiku-4-5-20251001',
      'claude-opus-5',
      'claude-sonnet-5',
      'fable',
      'haiku',
      'opus',
      'sonnet',
    ]) {
      assert.equal(managed.has(expected), true)
    }

    assert.equal(managedModelValues([]).size, 0)

    const custom: TierSpec[] = [
      {
        env: 'CUSTOM_MODEL',
        rungs: [
          {
            display: { description: 'custom', name: 'custom' },
            model: 'custom-non-anthropic-model',
            needs: 'none',
            provider: 'anthropic',
          },
        ],
      },
    ]
    assert.deepEqual(
      [...managedModelValues(custom)],
      ['custom-non-anthropic-model'],
    )
  })
})
