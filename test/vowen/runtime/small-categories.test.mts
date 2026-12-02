import assert from 'node:assert/strict'
import test from 'node:test'

import {
  joinAnd,
  joinList,
  joinOr,
} from '../../../.vowen/scripts/arrays/join.mts'
import {
  getArch,
  getOs,
  getTarget,
} from '../../../.vowen/scripts/constants/platform.mts'
import {
  extractFormatting,
  shouldSave,
  stringifyWithFormatting,
} from '../../../.vowen/scripts/json/format.mts'
import {
  sleep,
  yieldToEventLoop,
} from '../../../.vowen/scripts/promises/timers.mts'

test('list joining handles grammatical lists, separators, and coercion', () => {
  assert.equal(joinAnd(['red', 'green', 'blue']), 'red, green, and blue')
  assert.equal(joinOr(['yes', 'no']), 'yes or no')
  assert.equal(joinList([1, null], { with: ', ' }), '1, null')
  assert.equal(joinList([]), '')
})

test('JSON formatting preserves detected CRLF indentation and save comparisons', () => {
  const formatting = extractFormatting('{\r\n    "value": 1\r\n}')
  assert.deepEqual(formatting, { indent: 4, newline: '\r\n' })
  assert.equal(
    stringifyWithFormatting({ value: 1 }, formatting),
    '{\r\n    "value": 1\r\n}\r\n',
  )
  assert.equal(
    shouldSave({ a: 1 }, { a: 1 }, '{\n  "a": 1\n}\n', {
      ignoreWhitespace: true,
    }),
    false,
  )
  assert.equal(shouldSave({ a: 2 }, { a: 1 }, '{\n  "a": 1\n}\n'), true)
})

test('platform target composes the host OS and architecture', () => {
  assert.equal(getTarget().startsWith(`${getOs()}-${getArch()}`), true)
  assert.ok(getArch().length > 0)
})

test('timer helpers resolve asynchronously and clamp negative delays', async () => {
  let completed = false
  const pending = sleep(-1).then(() => {
    completed = true
  })
  assert.equal(completed, false)
  await pending
  assert.equal(completed, true)
  await yieldToEventLoop()
})
