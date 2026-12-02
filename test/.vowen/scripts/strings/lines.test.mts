import assert from 'node:assert/strict'
import test from 'node:test'

import { splitLines } from '../../../../.vowen/scripts/strings/lines.mts'

test('splitLines returns single empty string for empty input', () => {
  assert.deepEqual(splitLines(''), [''])
})

test('splitLines returns single element when input has no line breaks', () => {
  assert.deepEqual(splitLines('hello world'), ['hello world'])
})

test('splitLines normalizes CRLF and splits on LF without leaving trailing CR', () => {
  assert.deepEqual(splitLines('a\nb\nc'), ['a', 'b', 'c'])
  assert.deepEqual(splitLines('a\r\nb\r\nc'), ['a', 'b', 'c'])
  assert.deepEqual(splitLines('a\r\r\nb\nc'), ['a', 'b', 'c'])
  assert.deepEqual(splitLines('a\r\nb\nc\r\nd'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(splitLines('a\rb'), ['a\rb'])
})

test('splitLines preserves empty lines and trailing empty entry after final newline', () => {
  assert.deepEqual(splitLines('a\n\nb\n'), ['a', '', 'b', ''])
  assert.deepEqual(splitLines('a\r\n\r\nb\r\n'), ['a', '', 'b', ''])
  assert.deepEqual(splitLines('\r\n'), ['', ''])
  assert.deepEqual(splitLines('\n\n'), ['', '', ''])
})
