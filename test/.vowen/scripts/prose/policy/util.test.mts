import assert from 'node:assert/strict'
import test from 'node:test'

import { WRITING_POLICY_RULES } from '../../../../../.vowen/scripts/prose/policy/rules/index.mts'
import { WRITING_POLICY_SOURCES } from '../../../../../.vowen/scripts/prose/policy/sources.mts'
import {
  VOWEN_WRITING_POLICY,
  VOWEN_WRITING_POLICY_VERSION,
  writingPolicyRuleById,
} from '../../../../../.vowen/scripts/prose/policy/util.mts'

test('VOWEN_WRITING_POLICY exposes frozen policy metadata and lookup helper', () => {
  assert.equal(VOWEN_WRITING_POLICY_VERSION, '1.0.0')
  assert.equal(Object.isFrozen(VOWEN_WRITING_POLICY), true)
  assert.equal(VOWEN_WRITING_POLICY.id, 'vowen-writing-policy')
  assert.equal(VOWEN_WRITING_POLICY.name, 'Vowen writing policy')
  assert.equal(VOWEN_WRITING_POLICY.version, VOWEN_WRITING_POLICY_VERSION)
  assert.equal(VOWEN_WRITING_POLICY.rules, WRITING_POLICY_RULES)
  assert.equal(VOWEN_WRITING_POLICY.sources, WRITING_POLICY_SOURCES)

  const st01 = writingPolicyRuleById('ST-01')
  assert.ok(st01)
  assert.equal(st01.id, 'ST-01')
  assert.equal(st01.family, 'Structure and formatting')

  const tc08 = writingPolicyRuleById('TC-08')
  assert.ok(tc08)
  assert.equal(tc08.id, 'TC-08')
  assert.equal(tc08.family, 'Technical communication')

  assert.equal(writingPolicyRuleById('UNKNOWN-99'), undefined)
})
