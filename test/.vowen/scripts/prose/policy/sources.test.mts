import assert from 'node:assert/strict'
import test from 'node:test'

import { WRITING_POLICY_SOURCES } from '../../../../../.vowen/scripts/prose/policy/sources.mts'

test('WRITING_POLICY_SOURCES defines the frozen adopted source inventory', () => {
  assert.equal(Object.isFrozen(WRITING_POLICY_SOURCES), true)
  assert.equal(WRITING_POLICY_SOURCES.length, 19)
  assert.deepEqual(
    WRITING_POLICY_SOURCES.map(source => source.id),
    [
      'G-scope',
      'G-tone',
      'G-access',
      'G-global',
      'G-word',
      'G-tense',
      'G-pronouns',
      'G-procedures',
      'G-code',
      'G-numbers',
      'G-dates',
      'G-headings',
      'G-lists',
      'G-tables',
      'G-links',
      'G-ui',
      'G-notices',
      'STE',
      'F',
    ],
  )

  for (const source of WRITING_POLICY_SOURCES) {
    assert.ok(source.id.trim().length > 0)
    assert.ok(source.label.trim().length > 0)
    assert.ok(source.reference.trim().length > 0)
    assert.ok(source.decision.trim().length > 0)
  }

  const vowenSource = WRITING_POLICY_SOURCES.find(source => source.id === 'F')
  assert.deepEqual(vowenSource, {
    id: 'F',
    label: 'Vowen requirements',
    reference: 'docs/vowen/agents.md/prose-style-and-doctrine.md',
    decision:
      'Use exact values, evidence, universal readability, concise replies, and shared enforcement.',
  })
})
