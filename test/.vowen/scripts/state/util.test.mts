import assert from 'node:assert/strict'
import test from 'node:test'

import { isPlainStateRecord } from '../../../../.vowen/scripts/state/util.mts'

test('isPlainStateRecord accepts plain objects and null-prototype objects', () => {
  assert.equal(isPlainStateRecord({}), true)
  assert.equal(isPlainStateRecord({ key: 'value', count: 1 }), true)
  assert.equal(isPlainStateRecord(Object.create(null)), true)
})

test('isPlainStateRecord rejects primitives, arrays, and non-plain objects', () => {
  class CustomRecord {
    value = 1
  }

  const nonPlainValues: unknown[] = [
    null,
    undefined,
    'text',
    42,
    true,
    false,
    Symbol('sym'),
    1n,
    () => {},
    [],
    [1, 2, 3],
    new Date(),
    new Map(),
    new Set(),
    new CustomRecord(),
    Object.create({ inherited: true }),
  ]

  for (const value of nonPlainValues) {
    assert.equal(isPlainStateRecord(value), false)
  }
})
