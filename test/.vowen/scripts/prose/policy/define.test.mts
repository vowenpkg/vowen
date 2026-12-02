import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION,
  definePolicyRules,
  type RuleFamilyContract,
} from '../../../../../.vowen/scripts/prose/policy/define.mts'

const CONTRACT: RuleFamilyContract = {
  evaluator: 'evaluators/default.mts',
  exclusions: ['code fences'],
  family: 'style',
  owner: 'prose-team',
  subject: 'content',
  surfaces: ['documentation', 'cli-text'],
  testSuite: 'test/repo/unit/prose/style.test.mts',
}

test('DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION has expected frozen shape', () => {
  assert.equal(
    Object.isFrozen(DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION),
    true,
  )
  assert.equal(
    Object.isFrozen(DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.fixtures),
    true,
  )
  assert.equal(
    DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.evaluator,
    'evaluators/deterministic.mts',
  )
  assert.equal(
    DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.implementation,
    'partial',
  )
  assert.equal(
    DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION.fixtures.state,
    'implemented',
  )
})

test('definePolicyRules returns empty frozen array for empty rows', () => {
  const rules = definePolicyRules(CONTRACT, [])
  assert.equal(Object.isFrozen(rules), true)
  assert.deepEqual(rules, [])
})

test('definePolicyRules applies contract defaults and implementation overrides', () => {
  const rules = definePolicyRules(CONTRACT, [
    [
      'ST-01',
      'Keep sentences concise.',
      ['style-guide.md'],
      ['review'],
      'Sentences remain short.',
      ['sentence-length'],
    ],
    [
      'ST-08',
      'Avoid em dashes.',
      ['style-guide.md'],
      ['deterministic'],
      'No em dashes in prose.',
      ['em-dash-scan'],
      DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION,
    ],
  ])

  assert.equal(Object.isFrozen(rules), true)
  assert.equal(rules.length, 2)

  const [planned, partial] = rules
  assert.ok(planned)
  assert.equal(Object.isFrozen(planned), true)
  assert.equal(Object.isFrozen(planned.sources), true)
  assert.equal(Object.isFrozen(planned.methods), true)
  assert.equal(Object.isFrozen(planned.surfaces), true)
  assert.equal(Object.isFrozen(planned.exclusions), true)
  assert.equal(Object.isFrozen(planned.subchecks), true)
  assert.equal(Object.isFrozen(planned.fixtures), true)
  assert.equal(Object.isFrozen(planned.fixtures.ids), true)

  assert.deepEqual(planned, {
    acceptance: 'Sentences remain short.',
    evaluator: 'evaluators/default.mts',
    exclusions: ['code fences'],
    family: 'style',
    fixtures: {
      ids: ['st-01.violating', 'st-01.valid', 'st-01.exception'],
      state: 'planned',
      testSuite: 'test/repo/unit/prose/style.test.mts',
    },
    id: 'ST-01',
    implementation: 'planned',
    methods: ['review'],
    owner: 'prose-team',
    requirement: 'Keep sentences concise.',
    severity: 'error',
    sources: ['style-guide.md'],
    subchecks: ['sentence-length'],
    subject: 'content',
    surfaces: ['documentation', 'cli-text'],
  })

  assert.ok(partial)
  assert.equal(partial.evaluator, 'evaluators/deterministic.mts')
  assert.equal(partial.implementation, 'partial')
  assert.equal(partial.fixtures.state, 'implemented')
  assert.equal(
    partial.fixtures.testSuite,
    'test/repo/unit/prose/evaluators/deterministic.test.mts',
  )
  assert.deepEqual(partial.fixtures.ids, [
    'st-08.violating',
    'st-08.valid',
    'st-08.exception',
  ])
})
