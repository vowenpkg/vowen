import { merge, objectAssign, objectFreeze } from "../../../../catalog/utilities/objects/mutate.mjs"

import { describe, expect, it } from 'vitest'

describe('objectAssign', () => {
    it('should copy properties from source to target', () => {
      const target = { a: 1 }
      const source = { b: 2, c: 3 }
      const result = objectAssign(target, source)
      expect(result).toBe(target)
      expect(result).toEqual({ a: 1, b: 2, c: 3 })
    })

    it('should handle multiple sources', () => {
      const result = objectAssign({}, { a: 1 }, { b: 2 }, { c: 3 })
      expect(result).toEqual({ a: 1, b: 2, c: 3 })
    })

    it('should overwrite existing properties', () => {
      const result = objectAssign({ a: 1 }, { a: 2 })
      expect(result).toEqual({ a: 2 })
    })
  })

describe('objectFreeze', () => {
    it('should freeze an object', () => {
      const obj = { a: 1 }
      const frozen = objectFreeze(obj)
      expect(Object.isFrozen(frozen)).toBe(true)
    })

    it('should prevent modifications', () => {
      const obj = { a: 1 }
      const frozen = objectFreeze(obj)
      expect(() => {
        ;(frozen as { a: number; b?: number | undefined }).b = 2
      }).toThrow()
    })
  })

describe('merge', () => {
    it('should deep merge objects', () => {
      const target = { a: 1, b: { c: 2 } }
      const source = { b: { d: 3 }, e: 4 }
      const result = merge(target, source)
      expect(result).toEqual({ a: 1, b: { c: 2, d: 3 }, e: 4 })
    })

    it('should replace arrays instead of merging', () => {
      const target = { a: [1, 2] }
      const source = { a: [3, 4] }
      const result = merge(target, source)
      expect(result).toEqual({ a: [3, 4] })
    })

    it('should handle nested objects', () => {
      const target = { a: { b: { c: 1 } } }
      const source = { a: { b: { d: 2 } } }
      const result = merge(target, source)
      expect(result).toEqual({ a: { b: { c: 1, d: 2 } } })
    })

    it('should handle non-object inputs', () => {
      expect(merge(undefined as unknown as object, { a: 1 })).toBeUndefined()
      expect(merge({ a: 1 }, undefined as unknown as object)).toEqual({ a: 1 })
    })
  })

describe('merge - prototype pollution', () => {
    it('never walks a JSON __proto__ key onto Object.prototype', () => {
      const source = JSON.parse('{"__proto__":{"polluted":"yes"}}')
      merge({}, source)
      expect(({} as { polluted?: string | undefined }).polluted).toBeUndefined()
      expect(
        (Object.prototype as { polluted?: string | undefined }).polluted,
      ).toBeUndefined()
    })

    it('skips constructor and prototype source keys', () => {
      const source = JSON.parse(
        '{"constructor":{"hacked":1},"prototype":{"hacked":1},"ok":2}',
      )
      const target: Record<string, unknown> = {}
      const result = merge(target, source) as Record<string, unknown>
      expect(result['ok']).toBe(2)
      expect(Object.hasOwn(target, 'constructor')).toBe(false)
      expect(Object.hasOwn(target, 'prototype')).toBe(false)
      expect(
        (Object.prototype as { hacked?: number | undefined }).hacked,
      ).toBeUndefined()
    })
  })

describe('merge - additional edge cases', () => {
    it('should handle symbol keys', () => {
      const sym = Symbol('test')
      const target = { a: 1 }
      const source = { [sym]: 'value', b: 2 }
      merge(target, source)
      expect((target as unknown as Record<symbol, string>)[sym]).toBe('value')
      expect((target as { a: number; b: number }).b).toBe(2)
    })

    it('should replace object with array', () => {
      const target = { a: { b: 1 } }
      const source = { a: [1, 2, 3] }
      merge(target, source)
      expect(target.a).toEqual([1, 2, 3])
    })

    it('should replace array with object', () => {
      const target = { a: [1, 2, 3] }
      const source = { a: { b: 1 } }
      merge(target, source)
      expect(target.a).toEqual({ b: 1 })
    })

    it('should handle undefined values', () => {
      const target = { a: { b: 1 } }
      const source = { a: undefined }
      merge(target, source)
      expect(target.a).toBe(undefined)
    })

    it('should handle merging into empty object', () => {
      const target = {}
      const source = { a: 1, b: { c: 2 } }
      merge(target, source)
      expect(target).toEqual({ a: 1, b: { c: 2 } })
    })

    it('should handle deeply nested structures', () => {
      const target = { a: { b: { c: { d: 1 } } } }
      const source = { a: { b: { c: { e: 2 } } } }
      merge(target, source)
      expect(target).toEqual({ a: { b: { c: { d: 1, e: 2 } } } })
    })
  })

describe('merge - edge cases', () => {
    it('should return target when source is undefined', () => {
      const target = { a: 1 }
      const result = merge(target, undefined as unknown as object)
      expect(result).toBe(target)
    })

    it('should return target when target is undefined', () => {
      const source = { b: 2 }
      const result = merge(undefined as unknown as object, source)
      expect(result).toBe(undefined)
    })

    it('should handle nested null/undefined in merge queue', () => {
      const target = { a: undefined, b: undefined }
      const source = { a: { c: 1 }, b: { d: 2 } }
      const result = merge(target, source)
      // Null/undefined values in the queue should continue without throwing
      expect(result).toMatchObject({ a: { c: 1 }, b: { d: 2 } })
    })

    it('should skip array merging when target has array', () => {
      const target = { a: [1, 2] }
      const source = { a: [3, 4] }
      const result = merge(target, source)
      expect(result.a).toEqual([3, 4])
    })

    it('should skip array merging when source has array', () => {
      const target = { a: { b: 1 } }
      const source = { a: [1, 2] }
      const result = merge(target, source)
      expect(result.a).toEqual([1, 2])
    })

    it('skips falsy currentSource/currentTarget at queue level (undefined source)', () => {
      // Testing the undefined-source path needs loosely-typed inputs.
      // oxlint-disable-next-line typescript/no-explicit-any -- test input
      const target: any = { a: { b: 1 } }
      // oxlint-disable-next-line typescript/no-explicit-any -- test input
      const source: any = { a: undefined }
      const result = merge(target, source) as { a: unknown }
      expect(result.a).toBeUndefined()
    })

    it('skips array-array at queue level (skip if either is array)', () => {
      const target = { a: { b: 1 } }
      const source = { a: [1, 2, 3] }
      const result = merge(target, source)
      expect(result.a).toEqual([1, 2, 3])
    })

    it('handles nested array within object (skip array iteration)', () => {
      const target = { x: { items: [1, 2] } }
      const source = { x: { items: [3, 4, 5] } }
      const result = merge(target, source)
      expect(result.x.items).toEqual([3, 4, 5])
    })
  })
