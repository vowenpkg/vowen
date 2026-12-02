import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AI_HANDLED_RULES,
  PARTIAL_AUTOFIX_RESIDUE,
  RULE_GUIDANCE,
  RULE_MODEL_TIER,
  TIER_EFFORT,
  TIER_MODEL,
  escalateTier,
} from '../../../../.vowen/scripts/ai-lint-fix/rule-guidance.mts'
import { AI_TIER } from '../../../../.vowen/scripts/ai-lint-fix/runtime.mts'

test('AI_HANDLED_RULES matches RULE_MODEL_TIER and RULE_GUIDANCE keys', () => {
  const handled = [...AI_HANDLED_RULES].toSorted()
  const tierKeys = Object.keys(RULE_MODEL_TIER).toSorted()
  const guidanceKeys = Object.keys(RULE_GUIDANCE).toSorted()

  assert.deepEqual(tierKeys, handled)
  assert.deepEqual(guidanceKeys, handled)
  assert.equal(AI_HANDLED_RULES.has('vowen/prefer-node-builtin-imports'), false)
  assert.equal(AI_HANDLED_RULES.has('vowen/no-namespace-import'), false)

  for (const ruleId of AI_HANDLED_RULES) {
    assert.equal(typeof RULE_GUIDANCE[ruleId], 'string')
    assert.ok(RULE_GUIDANCE[ruleId]!.length > 0, `empty guidance for ${ruleId}`)
  }

  for (const [ruleId, reason] of Object.entries(PARTIAL_AUTOFIX_RESIDUE)) {
    assert.equal(AI_HANDLED_RULES.has(ruleId), true)
    assert.ok(reason.length > 0, `empty residue reason for ${ruleId}`)
  }
})

test('lookup tables use null prototypes and align with AI_TIER', () => {
  const nullProto = Object.getPrototypeOf({ __proto__: null })
  assert.equal(Object.getPrototypeOf(RULE_MODEL_TIER), nullProto)
  assert.equal(Object.getPrototypeOf(TIER_MODEL), nullProto)
  assert.equal(Object.getPrototypeOf(TIER_EFFORT), nullProto)
  assert.equal(Object.getPrototypeOf(RULE_GUIDANCE), nullProto)
  assert.equal(Object.getPrototypeOf(PARTIAL_AUTOFIX_RESIDUE), nullProto)

  assert.deepEqual(
    { ...TIER_MODEL },
    {
      haiku: AI_TIER.haiku.model,
      opus: AI_TIER.opus.model,
      sonnet: AI_TIER.sonnet.model,
    },
  )
  assert.deepEqual(
    { ...TIER_EFFORT },
    {
      haiku: AI_TIER.haiku.effort,
      opus: AI_TIER.opus.effort,
      sonnet: AI_TIER.sonnet.effort,
    },
  )
})

test('escalateTier returns the highest tier in the batch or defaults to haiku', () => {
  assert.equal(escalateTier([]), 'haiku')
  assert.equal(escalateTier(['unknown/rule']), 'haiku')
  assert.equal(
    escalateTier(['unknown/rule', 'vowen/inclusive-language']),
    'haiku',
  )
  assert.equal(
    escalateTier([
      'vowen/prefer-exists-sync',
      'vowen/prefer-non-capturing-group',
      'vowen/prefer-vowen-lib-normalize-path',
      'vowen/require-regex-comment',
    ]),
    'haiku',
  )
  assert.equal(
    escalateTier([
      'vowen/inclusive-language',
      'vowen/prefer-undefined-over-null',
    ]),
    'haiku',
  )
  assert.equal(
    escalateTier(['vowen/inclusive-language', 'vowen/prefer-async-spawn']),
    'sonnet',
  )
  assert.equal(
    escalateTier([
      'vowen/inclusive-language',
      'vowen/max-file-lines',
      'vowen/prefer-async-spawn',
    ]),
    'opus',
  )
})
