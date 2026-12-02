import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ACCESSIBILITY_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/accessibility.mts'
import { AGENT_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/agent.mts'
import { EVIDENCE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/evidence.mts'
import { GOVERNANCE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/governance.mts'
import { WRITING_POLICY_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/index.mts'
import { LANGUAGE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/language.mts'
import { NUMBER_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/numbers.mts'
import { SCOPE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/scope.mts'
import { STRUCTURE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/structure.mts'
import { TECHNICAL_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/technical.mts'

describe('WRITING_POLICY_RULES', () => {
  it('freezes and aggregates all policy rule families in canonical order', () => {
    assert.equal(Object.isFrozen(WRITING_POLICY_RULES), true)

    const expected = [
      ...SCOPE_RULES,
      ...AGENT_RULES,
      ...LANGUAGE_RULES,
      ...NUMBER_RULES,
      ...STRUCTURE_RULES,
      ...ACCESSIBILITY_RULES,
      ...TECHNICAL_RULES,
      ...EVIDENCE_RULES,
      ...GOVERNANCE_RULES,
    ]

    assert.equal(WRITING_POLICY_RULES.length, expected.length)
    for (const [index, rule] of expected.entries()) {
      assert.equal(WRITING_POLICY_RULES[index], rule)
    }
  })

  it('assigns unique rule identifiers across the full policy catalog', () => {
    const ids = WRITING_POLICY_RULES.map(rule => rule.id)
    assert.equal(new Set(ids).size, ids.length)
  })
})
