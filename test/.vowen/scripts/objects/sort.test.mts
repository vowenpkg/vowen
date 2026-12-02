import assert from 'node:assert/strict'
import test from 'node:test'
import { toSortedObject } from '../../../../.vowen/scripts/objects/sort.mts'

test('toSortedObject returns an empty object for empty input', () => {
  const input = {}
  const result = toSortedObject(input)
  assert.deepEqual(result, {})
  assert.notEqual(result, input)
})

test('toSortedObject sorts string keys deterministically without mutating input', () => {
  const input = { zeta: 1, alpha: 2, mu: { nested: true } }
  const result = toSortedObject(input)
  assert.deepEqual(Object.keys(result), ['alpha', 'mu', 'zeta'])
  assert.deepEqual(Object.keys(input), ['zeta', 'alpha', 'mu'])
  assert.deepEqual(result, { alpha: 2, mu: { nested: true }, zeta: 1 })
})

test('toSortedObject sorts both symbol and string keys by String(key)', () => {
  const symZ = Symbol('z')
  const symA = Symbol('a')
  const input = {
    bKey: 'b',
    [symZ]: 'sz',
    aKey: 'a',
    [symA]: 'sa',
  }
  const result = toSortedObject(input)
  assert.deepEqual(Reflect.ownKeys(result), ['aKey', 'bKey', symA, symZ])
  assert.equal(result[symA], 'sa')
  assert.equal(result[symZ], 'sz')
  assert.equal(result.aKey, 'a')
  assert.equal(result.bKey, 'b')
})
