import assert from 'node:assert/strict'
import test from 'node:test'

import { extractCppComments } from '../../../../../.vowen/scripts/comment-review/extract/cpp.mts'

test('extractCppComments scans C++ comments including spliced lines and raw strings', () => {
  const source = [
    'const char* s = R"raw(// ignored inside raw string)raw";',
    '// spliced line 1 \\',
    'continued line 2',
    '/* block */',
  ].join('\n')

  const units = extractCppComments('main.cpp', source)
  assert.equal(units.length, 2)
  assert.equal(units[0]?.language, 'cpp')
  assert.equal(units[0]?.kind, 'line')
  assert.equal(units[0]?.text, 'spliced line 1 \\\ncontinued line 2')
  assert.equal(units[1]?.kind, 'block')
  assert.equal(units[1]?.text, 'block')
})
