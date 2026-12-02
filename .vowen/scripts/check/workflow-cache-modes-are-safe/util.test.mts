import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isPlainObject } from '../../objects/plain-object.mts'

describe('workflow cache check object predicate', () => {
  it('accepts plain and null-prototype objects', () => {
    assert.equal(isPlainObject({}), true)
    assert.equal(isPlainObject({ value: true }), true)
    assert.equal(isPlainObject(Object.create(null)), true)
    assert.equal(isPlainObject(Object.create(Object.prototype)), true)
  })

  it('rejects arrays, built-ins, and non-objects', () => {
    assert.equal(isPlainObject([]), false)
    assert.equal(isPlainObject(new Date()), false)
    assert.equal(isPlainObject(new Map()), false)
    assert.equal(isPlainObject(new Set()), false)
    assert.equal(isPlainObject(/pattern/), false)
    assert.equal(isPlainObject(null), false)
    assert.equal(isPlainObject(undefined), false)
    assert.equal(isPlainObject(1), false)
    assert.equal(isPlainObject('value'), false)
    assert.equal(
      isPlainObject(() => undefined),
      false,
    )
  })
})
