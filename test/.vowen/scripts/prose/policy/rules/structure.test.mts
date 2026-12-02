import assert from 'node:assert/strict'
import test from 'node:test'

import { DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION } from '../../../../../../.vowen/scripts/prose/policy/define.mts'
import { STRUCTURE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/structure.mts'

test('STRUCTURE_RULES defines frozen ST-01 through ST-08 rules with expected metadata', () => {
  assert.equal(Object.isFrozen(STRUCTURE_RULES), true)
  assert.equal(STRUCTURE_RULES.length, 8)
  assert.deepEqual(
    STRUCTURE_RULES.map(rule => rule.id),
    ['ST-01', 'ST-02', 'ST-03', 'ST-04', 'ST-05', 'ST-06', 'ST-07', 'ST-08'],
  )

  for (const rule of STRUCTURE_RULES) {
    assert.equal(Object.isFrozen(rule), true)
    assert.equal(rule.family, 'Structure and formatting')
    assert.equal(rule.owner, 'structure')
    assert.equal(rule.subject, 'content')
    assert.equal(rule.severity, 'error')
    assert.deepEqual(rule.surfaces, [
      'agent-final',
      'detailed-answer',
      'documentation',
      'external-message',
      'cli-text',
    ])
    assert.deepEqual(rule.exclusions, [
      'short replies do not require headings',
      'protected spans retain their exact bytes',
    ])
    assert.deepEqual(rule.fixtures.ids, [
      `${rule.id.toLowerCase()}.violating`,
      `${rule.id.toLowerCase()}.valid`,
      `${rule.id.toLowerCase()}.exception`,
    ])
  }

  for (const rule of STRUCTURE_RULES.slice(0, 7)) {
    assert.equal(rule.implementation, 'planned')
    assert.equal(rule.evaluator, 'rules/structure.mts + review.mts')
    assert.equal(rule.fixtures.state, 'planned')
    assert.equal(
      rule.fixtures.testSuite,
      'test/repo/unit/prose/rules/structure.test.mts',
    )
  }

  const st08 = STRUCTURE_RULES[7]!
  assert.equal(st08.id, 'ST-08')
  assert.equal(
    st08.implementation,
    DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.implementation,
  )
  assert.equal(
    st08.evaluator,
    DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.evaluator,
  )
  assert.deepEqual(st08.fixtures, {
    state: DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.fixtures.state,
    testSuite: DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.fixtures.testSuite,
    ids: ['st-08.violating', 'st-08.valid', 'st-08.exception'],
  })
})
