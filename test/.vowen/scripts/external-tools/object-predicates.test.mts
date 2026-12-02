import assert from 'node:assert/strict'
import test from 'node:test'

import { isObject } from '../../../../.vowen/scripts/external-tools/object-predicates.mts'

test('isObject accepts non-null object values including arrays and null-prototype objects', () => {
  assert.equal(isObject({}), true)
  assert.equal(isObject({ a: 1 }), true)
  assert.equal(isObject([]), true)
  assert.equal(isObject(new Date()), true)
  assert.equal(isObject(Object.create(null)), true)
})

test('isObject rejects null and primitive or function values', () => {
  assert.equal(isObject(null), false)
  assert.equal(isObject(undefined), false)
  assert.equal(isObject('value'), false)
  assert.equal(isObject(1), false)
  assert.equal(isObject(true), false)
  assert.equal(isObject(Symbol('s')), false)
  assert.equal(isObject(1n), false)
  assert.equal(
    isObject(() => undefined),
    false,
  )
})
