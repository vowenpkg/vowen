import assert from 'node:assert/strict'
import test from 'node:test'

import {
  joinAnd,
  joinList,
  joinOr,
} from '../../../../.vowen/scripts/arrays/join.mts'

test('joinList joins with empty string when options or options.with are omitted', () => {
  assert.equal(joinList([]), '')
  assert.equal(joinList(['a', 'b', 'c']), 'abc')
  assert.equal(joinList(['a', 'b', 'c'], {}), 'abc')
  assert.equal(joinList(['a', 'b', 'c'], { with: undefined }), 'abc')
})

test('joinList joins with custom separator when options.with is specified', () => {
  assert.equal(joinList([], { with: ', ' }), '')
  assert.equal(joinList(['a'], { with: ', ' }), 'a')
  assert.equal(joinList(['a', 'b', 'c'], { with: ', ' }), 'a, b, c')
  assert.equal(joinList(['a', 'b'], { with: '' }), 'ab')
})

test('joinList formats conjunctions when with is "and"', () => {
  assert.equal(joinList([], { with: 'and' }), '')
  assert.equal(joinList(['a'], { with: 'and' }), 'a')
  assert.equal(joinList(['a', 'b'], { with: 'and' }), 'a and b')
  assert.equal(joinList(['a', 'b', 'c'], { with: 'and' }), 'a, b, and c')
})

test('joinList formats disjunctions when with is "or"', () => {
  assert.equal(joinList([], { with: 'or' }), '')
  assert.equal(joinList(['a'], { with: 'or' }), 'a')
  assert.equal(joinList(['a', 'b'], { with: 'or' }), 'a or b')
  assert.equal(joinList(['a', 'b', 'c'], { with: 'or' }), 'a, b, or c')
})

test('joinList converts non-string items using String()', () => {
  assert.equal(
    joinList([1, true, null, undefined, { toString: () => 'custom' }], {
      with: '-',
    }),
    '1-true-null-undefined-custom',
  )
})

test('joinAnd formats items as an English conjunction', () => {
  assert.equal(joinAnd([]), '')
  assert.equal(joinAnd(['one']), 'one')
  assert.equal(joinAnd(['one', 'two']), 'one and two')
  assert.equal(joinAnd([1, 2, 3]), '1, 2, and 3')
})

test('joinOr formats items as an English disjunction', () => {
  assert.equal(joinOr([]), '')
  assert.equal(joinOr(['one']), 'one')
  assert.equal(joinOr(['one', 'two']), 'one or two')
  assert.equal(joinOr([1, 2, 3]), '1, 2, or 3')
})
