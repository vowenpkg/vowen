import { expect, it } from 'vitest'
import { merge } from '../../../packages/pasta/src/objects/mutate.mts'

it('does not merge top-level arrays into arrays or records', () => {
  const array = [1, 2]
  const record = { value: 1 }
  expect(merge(array, [3, 4])).toBe(array)
  expect(array).toEqual([1, 2])
  expect(merge(record, [3, 4])).toBe(record)
  expect(record).toEqual({ value: 1 })
  expect(merge(array, { value: 2 })).toBe(array)
  expect(array).toEqual([1, 2])
})

it('terminates matching cyclic graphs with the documented loop error', () => {
  const source: { self?: unknown } = {}
  const target: { self?: unknown } = {}
  source.self = source
  target.self = target
  expect(() => merge(target, source)).toThrow(
    'Detected infinite loop in object crawl of merge',
  )
  expect(target.self).toBe(target)
}, 20_000)
