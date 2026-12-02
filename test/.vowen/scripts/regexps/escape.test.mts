import assert from 'node:assert/strict'
import test from 'node:test'

import { escapeRegExp } from '../../../../.vowen/scripts/regexps/escape.mts'

test('escapeRegExp exposes RegExp.escape', () => {
  assert.equal(escapeRegExp, RegExp.escape)
})

test('escapeRegExp escapes regex metacharacters so patterns match literally', () => {
  const literals = [
    '',
    'plain',
    'a.b*c+d?e^f$g(h)i[j]{k}|l\\m/n-o',
    '123abc',
    ' space\tand\nnewline',
    'hello 世界 🚀',
  ]

  for (const literal of literals) {
    const escaped = escapeRegExp(literal)
    assert.equal(escaped, RegExp.escape(literal))

    const exactPattern = new RegExp(`^${escaped}$`, 'u')
    assert.equal(exactPattern.test(literal), true)
  }

  const wildcard = escapeRegExp('a.b')
  assert.equal(new RegExp(`^${wildcard}$`).test('axb'), false)
  assert.equal(new RegExp(`^${wildcard}$`).test('a.b'), true)
})

test('escapeRegExp throws TypeError for non-string input', () => {
  assert.throws(() => escapeRegExp(123 as unknown as string), {
    name: 'TypeError',
  })
})
