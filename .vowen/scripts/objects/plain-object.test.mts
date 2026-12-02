import { describe, expect, it } from 'vitest'
import { isPlainObject } from './plain-object.mts'

describe('isPlainObject', () => {
  it('accepts regular and null-prototype objects', () => {
    expect(isPlainObject({ key: 'value' })).toBe(true)
    expect(isPlainObject(Object.create(null))).toBe(true)
  })

  it('rejects arrays, built-ins, and primitives', () => {
    for (const value of [
      [],
      new Date(),
      new Map(),
      new Set(),
      /pattern/,
      new Error(),
      null,
      undefined,
      'text',
      1,
      true,
    ]) {
      expect(isPlainObject(value)).toBe(false)
    }
  })

  it('rejects objects with a custom prototype', () => {
    expect(isPlainObject(Object.create({ inherited: true }))).toBe(false)
  })
})
