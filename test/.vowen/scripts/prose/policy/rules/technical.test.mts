import assert from 'node:assert/strict'
import test from 'node:test'

import { TECHNICAL_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/technical.mts'

test('TECHNICAL_RULES defines frozen TC-01 through TC-08 rules with expected metadata', () => {
  assert.equal(Object.isFrozen(TECHNICAL_RULES), true)
  assert.equal(TECHNICAL_RULES.length, 8)
  assert.deepEqual(
    TECHNICAL_RULES.map(rule => rule.id),
    ['TC-01', 'TC-02', 'TC-03', 'TC-04', 'TC-05', 'TC-06', 'TC-07', 'TC-08'],
  )

  for (const rule of TECHNICAL_RULES) {
    assert.equal(Object.isFrozen(rule), true)
    assert.equal(rule.family, 'Technical communication')
    assert.equal(rule.owner, 'technical')
    assert.equal(rule.subject, 'repository')
    assert.equal(rule.severity, 'error')
    assert.equal(rule.implementation, 'planned')
    assert.equal(rule.evaluator, 'rules/technical.mts + review.mts')
    assert.deepEqual(rule.surfaces, [
      'detailed-answer',
      'documentation',
      'external-message',
      'cli-text',
      'repository-audit',
    ])
    assert.deepEqual(rule.exclusions, [
      'protected spans retain their exact bytes',
    ])
    assert.deepEqual(rule.fixtures, {
      state: 'planned',
      testSuite: 'test/repo/unit/prose/rules/technical.test.mts',
      ids: [
        `${rule.id.toLowerCase()}.violating`,
        `${rule.id.toLowerCase()}.valid`,
        `${rule.id.toLowerCase()}.exception`,
      ],
    })
    assert.ok(rule.sources.length > 0)
    assert.ok(rule.methods.length > 0)
    assert.ok(rule.subchecks.length > 0)
  }

  assert.deepEqual(TECHNICAL_RULES[5]!.methods, ['review'])
  assert.deepEqual(TECHNICAL_RULES[6]!.methods, ['review'])
  assert.deepEqual(TECHNICAL_RULES[4]!.sources, ['F'])
})
