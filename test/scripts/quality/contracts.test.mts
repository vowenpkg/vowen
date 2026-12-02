import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contracts, random } from '../../../scripts/quality/contracts.mts'

test('random produces reproducible sequences with independent state', () => {
  const left = random(42)
  const right = random(42)
  const expected = [73, 88, 67, 94, 61]
  assert.deepEqual(
    expected.map(() => left(100)),
    expected,
  )
  assert.deepEqual(
    expected.map(() => right(100)),
    expected,
  )
  assert.equal(random(-1)(100), random(0xffffffff)(100))
  assert.equal(random(42)(1), 0)
})

test('array chunk contract models a final partial chunk', () => {
  const contract = contracts.find(({ id }) => id === 'array-chunk')
  assert.ok(contract)
  const draws = [5, 4, 5, 6, 7, 8, 1]
  assert.deepEqual(
    contract.generate(() => draws.shift()!),
    {
      args: [[0, 1, 2, 3, 4], 2],
      expected: [[0, 1], [2, 3], [4]],
    },
  )
})
