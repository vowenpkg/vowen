import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { expect, it } from 'vitest'
import {
  arrayToSortedFallback,
  arrayToSplicedFallback,
  arrayWithFallback,
} from '../../../packages/pasta/src/primordials/array.mts'

it('validates sorting comparators, omitted delete counts and replacement index bounds', () => {
  expect(() => arrayToSortedFallback([1], 0)).toThrow(TypeError)
  expect(arrayToSortedFallback([3, 1, 2])).toEqual([1, 2, 3])
  expect(arrayToSplicedFallback([1, 2, 3], 1)).toEqual([1])
  expect(arrayWithFallback([1, 2, 3], Number.NaN, 9)).toEqual([9, 2, 3])
  expect(arrayWithFallback([1, 2, 3], -1, 9)).toEqual([1, 2, 9])
  expect(() => arrayWithFallback([1, 2, 3], -4, 9)).toThrow(RangeError)
  expect(() => arrayWithFallback([1, 2, 3], 3, 9)).toThrow(RangeError)
})

it('selects and executes compatibility exports when copying-array and map-upsert builtins are absent in an owned child', () => {
  const arrayUrl = new URL(
    '../../../packages/pasta/src/primordials/array.mts',
    import.meta.url,
  ).href
  const mapUrl = new URL(
    '../../../packages/pasta/src/primordials/map-set.mts',
    import.meta.url,
  ).href
  const polyfills = Object.fromEntries(
    ['array', 'group-by', 'promise'].map(name => [
      name,
      new URL(
        `../../../packages/pasta/src/polyfills/${name}.mjs`,
        import.meta.url,
      ).href,
    ]),
  )
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict'
    for (const key of ['toReversed', 'toSorted', 'toSpliced', 'with']) {
      Object.defineProperty(Array.prototype, key, { configurable: true, writable: true, value: undefined })
    }
    for (const prototype of [Map.prototype, WeakMap.prototype]) {
      for (const key of ['getOrInsert', 'getOrInsertComputed']) {
        Object.defineProperty(prototype, key, { configurable: true, writable: true, value: undefined })
      }
    }
    for (const [target, names] of [[Map, ['groupBy']], [Object, ['groupBy']], [Promise, ['try', 'withResolvers']]]) {
      for (const name of names) Object.defineProperty(target, name, { configurable: true, writable: true, value: undefined })
    }
    const arrays = await import(${JSON.stringify(arrayUrl)})
    const maps = await import(${JSON.stringify(mapUrl)})
    const input = [3, 1, 2]
    assert.deepEqual(arrays.ArrayPrototypeToReversed(input), [2, 1, 3])
    assert.deepEqual(arrays.ArrayPrototypeToSorted(input), [1, 2, 3])
    assert.deepEqual(arrays.ArrayPrototypeToSpliced(input, 1, 1, 9), [3, 9, 2])
    assert.deepEqual(arrays.ArrayPrototypeWith(input, -1, 9), [3, 1, 9])
    assert.deepEqual(input, [3, 1, 2])
    const arrayPolyfill = await import(${JSON.stringify(polyfills.array)})
    assert.equal(arrayPolyfill.arrayToReversedNative, undefined)
    assert.equal(arrayPolyfill.arrayToSortedNative, undefined)
    assert.deepEqual(arrayPolyfill.arrayToReversed(input), [2, 1, 3])
    assert.deepEqual(arrayPolyfill.arrayToSorted(input), [1, 2, 3])
    const grouping = await import(${JSON.stringify(polyfills['group-by'])})
    assert.deepEqual([...grouping.mapGroupBy([1, 2, 3], n => n % 2)], [[1, [1, 3]], [0, [2]]])
    const groups = grouping.objectGroupBy([1, 2, 3], n => n % 2)
    assert.equal(Object.getPrototypeOf(groups), null)
    assert.deepEqual(groups['1'], [1, 3])
    assert.deepEqual(groups['0'], [2])
    const promises = await import(${JSON.stringify(polyfills.promise)})
    assert.equal(await promises.promiseTry((a, b) => a + b, 1, 2), 3)
    const failure = new Error('callback failure')
    await assert.rejects(promises.promiseTry(() => { throw failure }), error => error === failure)
    const capability = promises.promiseWithResolvers()
    capability.resolve(42)
    assert.equal(await capability.promise, 42)
    for (const [Ctor, insert, compute] of [
      [Map, maps.MapPrototypeGetOrInsert, maps.MapPrototypeGetOrInsertComputed],
      [WeakMap, maps.WeakMapPrototypeGetOrInsert, maps.WeakMapPrototypeGetOrInsertComputed],
    ]) {
      const map = new Ctor()
      const key = {}
      assert.equal(insert(map, key, 1), 1)
      assert.equal(insert(map, key, 2), 1)
      assert.equal(compute(map, key, () => { throw new Error('existing entry must win') }), 1)
      const other = {}
      assert.equal(compute(map, other, actual => { assert.equal(actual, other); return 3 }), 3)
      assert.equal(map.get(other), 3)
    }
    process.stdout.write(JSON.stringify({ compatibilityExports: true, callerInput: input }))
  `,
    ],
    { encoding: 'utf8', timeout: 5000, env: process.env },
  )
  if (result.error) {
    throw result.error
  }
  expect(result.status).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  expect(JSON.parse(result.stdout)).toEqual({
    compatibilityExports: true,
    callerInput: [3, 1, 2],
  })
})
