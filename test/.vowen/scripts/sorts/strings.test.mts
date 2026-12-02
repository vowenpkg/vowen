import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareStr,
  compareStrLengthDesc,
} from '../../../../.vowen/scripts/sorts/strings.mts'

test('compareStr performs straight-ASCII three-way string comparison', () => {
  assert.equal(compareStr('a', 'b'), -1)
  assert.equal(compareStr('b', 'a'), 1)
  assert.equal(compareStr('a', 'a'), 0)

  assert.equal(compareStr('', ''), 0)
  assert.equal(compareStr('', 'a'), -1)
  assert.equal(compareStr('a', ''), 1)

  assert.equal(compareStr('a', 'ab'), -1)
  assert.equal(compareStr('ab', 'a'), 1)

  // Straight code-unit comparison: uppercase precedes lowercase and '10' precedes '2'.
  assert.equal(compareStr('Z', 'a'), -1)
  assert.equal(compareStr('10', '2'), -1)
  assert.equal(compareStr('2', '10'), 1)
})

test('compareStr sorts arrays in lexicographical code-unit order', () => {
  assert.deepEqual(['b', '10', 'a', '2', 'A'].toSorted(compareStr), [
    '10',
    '2',
    'A',
    'a',
    'b',
  ])
})

test('compareStrLengthDesc orders longer strings before shorter strings', () => {
  assert.ok(compareStrLengthDesc('ab', 'abcd') > 0)
  assert.ok(compareStrLengthDesc('abcd', 'ab') < 0)
  assert.equal(compareStrLengthDesc('abc', 'xyz'), 0)
  assert.equal(compareStrLengthDesc('', ''), 0)
  assert.equal(compareStrLengthDesc('abc', ''), -3)
  assert.equal(compareStrLengthDesc('', 'abc'), 3)
})

test('compareStrLengthDesc sorts prefix candidates longest-first', () => {
  assert.deepEqual(['ab', 'abcd', 'abc'].toSorted(compareStrLengthDesc), [
    'abcd',
    'abc',
    'ab',
  ])
  assert.deepEqual(
    ['qodo-ai', 'qodo-ai-bot', 'qodo'].toSorted(compareStrLengthDesc),
    ['qodo-ai-bot', 'qodo-ai', 'qodo'],
  )
})
