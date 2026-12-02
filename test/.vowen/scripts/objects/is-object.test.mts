import assert from 'node:assert/strict'
import test from 'node:test'
import { isObject } from '../../../../.vowen/scripts/objects/is-object.mts'

test('isObject returns true for non-null objects', () => {
  assert.equal(isObject({}), true)
  assert.equal(isObject({ key: 'value' }), true)
  assert.equal(isObject(Object.create(null)), true)
  assert.equal(isObject([]), true)
  assert.equal(isObject(new Date()), true)
  assert.equal(isObject(new Map()), true)
  assert.equal(isObject(new Set()), true)
  assert.equal(isObject(/pattern/), true)
})

test('isObject returns false for null, primitives, and functions', () => {
  for (const value of [
    null,
    undefined,
    '',
    'text',
    0,
    42,
    Number.NaN,
    true,
    false,
    Symbol('sym'),
    10n,
    () => {},
    function named() {},
  ]) {
    assert.equal(isObject(value), false)
  }
})
