import assert from 'node:assert/strict'
import test from 'node:test'
import { isPlainObject } from '../../../../.vowen/scripts/objects/plain-object.mts'

test('isPlainObject accepts regular and null-prototype objects', () => {
  assert.equal(isPlainObject({}), true)
  assert.equal(isPlainObject({ key: 'value' }), true)
  assert.equal(isPlainObject(Object.create(null)), true)
  assert.equal(isPlainObject(new Object()), true)
})

test('isPlainObject rejects arrays, built-ins, primitives, and functions', () => {
  for (const value of [
    [],
    [1, 2],
    new Date(),
    new Map(),
    new Set(),
    /pattern/,
    new Error('boom'),
    null,
    undefined,
    'text',
    1,
    true,
    Symbol('sym'),
    1n,
    () => {},
  ]) {
    assert.equal(isPlainObject(value), false)
  }
})

test('isPlainObject rejects objects with custom prototypes or class instances', () => {
  class Custom {
    prop = 1
  }
  assert.equal(isPlainObject(Object.create({ inherited: true })), false)
  assert.equal(isPlainObject(new Custom()), false)
})
