import assert from 'node:assert/strict'
import test from 'node:test'

import { extractGoComments } from '../../../../../.vowen/scripts/comment-review/extract/go.mts'

test('extractGoComments scans Go comments and ignores backtick raw strings', () => {
  const source = [
    'const raw = `\\ // ignored inside backtick`',
    '// go:build linux',
    '/* package doc */',
  ].join('\n')

  const units = extractGoComments('main.go', source)
  assert.equal(units.length, 2)
  assert.equal(units[0]?.language, 'go')
  assert.equal(units[0]?.protected, true)
  assert.equal(units[0]?.text, 'go:build linux')
  assert.equal(units[1]?.kind, 'block')
  assert.equal(units[1]?.text, 'package doc')
})
