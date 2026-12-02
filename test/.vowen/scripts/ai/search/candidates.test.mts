import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'

import {
  MAX_QUERY_BYTES,
  generateSearchActions,
} from '../../../../../.vowen/scripts/ai/search/candidates.mts'

test('generateSearchActions rejects oversized queries and null bytes', () => {
  assert.equal(MAX_QUERY_BYTES, 2048)
  assert.deepEqual(generateSearchActions(''), [])
  assert.deepEqual(generateSearchActions('a'.repeat(MAX_QUERY_BYTES + 1)), [])
  // Multibyte UTF-8 exceeding byte limit even when string length <= MAX_QUERY_BYTES.
  const multibyte = 'é'.repeat(1025)
  assert.ok(multibyte.length < MAX_QUERY_BYTES)
  assert.ok(Buffer.byteLength(multibyte) > MAX_QUERY_BYTES)
  assert.deepEqual(generateSearchActions(multibyte), [])
  assert.deepEqual(generateSearchActions('search\0term'), [])
})

test('generateSearchActions ignores stop words, short tokens, and punctuation-only text', () => {
  assert.deepEqual(
    generateSearchActions('about Find FOR from in of THE to where x !@#'),
    [],
  )
})

test('generateSearchActions emits find_files, grep, and multi_grep actions', () => {
  const actions = generateSearchActions(
    'Find src/app.ts and config.json for renderHeader or parse_token and renderHeader',
  )
  assert.deepEqual(actions, [
    {
      id: 'file_1',
      tool: 'find_files',
      query: 'src/app.ts',
    },
    {
      id: 'file_2',
      tool: 'find_files',
      query: 'config.json',
    },
    {
      id: 'grep_3',
      tool: 'grep',
      query: 'and',
    },
    {
      id: 'grep_4',
      tool: 'grep',
      query: 'renderHeader',
    },
    {
      id: 'grep_5',
      tool: 'grep',
      query: 'or',
    },
    {
      id: 'grep_6',
      tool: 'grep',
      query: 'parse_token',
    },
    {
      id: 'multi_7',
      tool: 'multi_grep',
      query: 'and renderHeader or parse_token',
      patterns: ['and', 'renderHeader', 'or', 'parse_token'],
    },
  ])
})

test('generateSearchActions omits multi_grep for a single literal term and skips hyphenated tokens', () => {
  const actions = generateSearchActions('alpha-beta onlyOne')
  assert.deepEqual(actions, [
    {
      id: 'grep_1',
      tool: 'grep',
      query: 'onlyOne',
    },
  ])
})

test('generateSearchActions caps unique tokens at 6 and multi_grep patterns at 4', () => {
  const actions = generateSearchActions(
    'one two three four five six seven eight',
  )
  assert.deepEqual(actions, [
    { id: 'grep_1', tool: 'grep', query: 'one' },
    { id: 'grep_2', tool: 'grep', query: 'two' },
    { id: 'grep_3', tool: 'grep', query: 'three' },
    { id: 'grep_4', tool: 'grep', query: 'four' },
    { id: 'grep_5', tool: 'grep', query: 'five' },
    { id: 'grep_6', tool: 'grep', query: 'six' },
    {
      id: 'multi_7',
      tool: 'multi_grep',
      query: 'one two three four',
      patterns: ['one', 'two', 'three', 'four'],
    },
  ])
})

test('generateSearchActions supports Unicode letters and digits and splits tokens over 64 chars', () => {
  const actions = generateSearchActions('café42 résumé99')
  assert.deepEqual(actions, [
    { id: 'grep_1', tool: 'grep', query: 'café42' },
    { id: 'grep_2', tool: 'grep', query: 'résumé99' },
    {
      id: 'multi_3',
      tool: 'multi_grep',
      query: 'café42 résumé99',
      patterns: ['café42', 'résumé99'],
    },
  ])

  const longToken = 'a'.repeat(70)
  const splitActions = generateSearchActions(longToken)
  assert.equal(splitActions.length, 3)
  assert.deepEqual(splitActions[0], {
    id: 'grep_1',
    tool: 'grep',
    query: 'a'.repeat(64),
  })
  assert.deepEqual(splitActions[1], {
    id: 'grep_2',
    tool: 'grep',
    query: 'a'.repeat(6),
  })
})
