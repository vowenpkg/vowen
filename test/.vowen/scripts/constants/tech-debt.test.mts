import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FILE_SIZE_RULE_DISABLED_PREFIXES,
  HARD_FILE_LINE_LIMIT,
  SOFT_FILE_LINE_LIMIT,
  TECH_DEBT_VIOLATION_LIMIT,
  techDebtDisposition,
} from '../../../../.vowen/scripts/constants/tech-debt.mts'

test('tech-debt constants match expected bounds and prefixes', () => {
  assert.equal(TECH_DEBT_VIOLATION_LIMIT, 25)
  assert.equal(SOFT_FILE_LINE_LIMIT, 500)
  assert.equal(HARD_FILE_LINE_LIMIT, 1000)
  assert.deepEqual(FILE_SIZE_RULE_DISABLED_PREFIXES, [
    'packages/ai/catalog/',
    '.config/',
    'template/base/universal/.git-hooks/',
    '.vowen/scripts/',
    'template/base/universal/test/vowen/',
  ])
})

test('techDebtDisposition classifies clear, warning, and block states', () => {
  assert.equal(techDebtDisposition(0), 'clear')
  assert.equal(techDebtDisposition(1), 'warning')
  assert.equal(techDebtDisposition(TECH_DEBT_VIOLATION_LIMIT - 1), 'warning')
  assert.equal(techDebtDisposition(TECH_DEBT_VIOLATION_LIMIT), 'block')
  assert.equal(techDebtDisposition(TECH_DEBT_VIOLATION_LIMIT + 10), 'block')

  assert.equal(techDebtDisposition(0, { limit: 3 }), 'clear')
  assert.equal(techDebtDisposition(2, { limit: 3 }), 'warning')
  assert.equal(techDebtDisposition(3, { limit: 3 }), 'block')
})

test('techDebtDisposition rejects invalid findings and limits', () => {
  for (const invalidFindings of [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.throws(() => techDebtDisposition(invalidFindings), {
      name: 'RangeError',
      message: 'Tech-debt findings must be a non-negative integer.',
    })
  }

  for (const invalidLimit of [
    0,
    -2,
    2.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.throws(() => techDebtDisposition(0, { limit: invalidLimit }), {
      name: 'RangeError',
      message: 'Tech-debt limit must be a positive integer.',
    })
  }
})
