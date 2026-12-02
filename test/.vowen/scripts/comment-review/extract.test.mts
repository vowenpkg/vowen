import assert from 'node:assert/strict'
import test from 'node:test'

import { extractComments } from '../../../../.vowen/scripts/comment-review/extract.mts'

test('extractComments dispatches supported extensions case-insensitively', () => {
  const rustUnits = extractComments('lib.RS', '// rust note')
  assert.equal(rustUnits.length, 1)
  assert.equal(rustUnits[0]?.language, 'rust')

  const goUnits = extractComments('main.go', '// go note')
  assert.equal(goUnits.length, 1)
  assert.equal(goUnits[0]?.language, 'go')

  for (const extension of ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.HPP']) {
    const units = extractComments(`file${extension}`, '// cpp note')
    assert.equal(units.length, 1)
    assert.equal(units[0]?.language, 'cpp')
  }

  for (const extension of ['.js', '.jsx', '.mjs', '.mts', '.ts', '.TSX']) {
    const units = extractComments(`file${extension}`, '// ts note')
    assert.equal(units.length, 1)
    assert.equal(units[0]?.language, 'typescript')
  }
})

test('extractComments returns empty array for unsupported extensions', () => {
  assert.deepEqual(extractComments('script.py', '// python'), [])
  assert.deepEqual(extractComments('README', '// no extension'), [])
})
