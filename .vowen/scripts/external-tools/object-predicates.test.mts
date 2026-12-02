import { describe, expect, it } from 'vitest'

import { isObject } from './object-predicates.mts'

describe('isObject', () => {
  it('accepts arrays and object instances', () => {
    expect(isObject([])).toBe(true)
    expect(isObject(new Date())).toBe(true)
    expect(isObject(Object.create(null))).toBe(true)
  })

  it('rejects null and primitive values', () => {
    expect(isObject(null)).toBe(false)
    expect(isObject(undefined)).toBe(false)
    expect(isObject('value')).toBe(false)
    expect(isObject(1)).toBe(false)
    expect(isObject(() => undefined)).toBe(false)
  })
})
