import assert from 'node:assert/strict'
import test from 'node:test'

import { extractTypeScriptComments } from '../../../../../.vowen/scripts/comment-review/extract/typescript.mts'

test('extractTypeScriptComments scans TypeScript comments across templates and regex literals', () => {
  const source = [
    'const re = /\\/\\/[/*]/giu // after regex',
    'const msg = `a ${/* inside template */ 1} b // ignored`',
    '/** JSDoc */',
  ].join('\n')

  const units = extractTypeScriptComments('index.mts', source)
  assert.equal(units.length, 3)
  assert.equal(units[0]?.language, 'typescript')
  assert.equal(units[0]?.text, 'after regex')
  assert.equal(units[1]?.kind, 'block')
  assert.equal(units[1]?.text, 'inside template')
  assert.equal(units[2]?.kind, 'doc')
  assert.equal(units[2]?.text, '* JSDoc')
})
