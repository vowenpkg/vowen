import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NEVER_WALKED_DIRS,
  NEVER_WALKED_JUNK,
  NEVER_WALKED_SUFFIXES,
  isNeverWalked,
} from '../../../../.vowen/scripts/fs/never-walked-entries.mts'

test('never-walked constants contain expected directories, junk, and suffixes', () => {
  assert.deepEqual(NEVER_WALKED_DIRS, ['.cache', '.git', 'node_modules'])
  assert.ok(NEVER_WALKED_JUNK.includes('.DS_Store'))
  assert.ok(NEVER_WALKED_JUNK.includes('Thumbs.db'))
  assert.deepEqual(NEVER_WALKED_SUFFIXES, [
    '~',
    '.swp',
    '.swo',
    '.orig',
    '.rej',
  ])
})

test('isNeverWalked matches all configured dirs, junk entries, and suffixes', () => {
  for (const dir of NEVER_WALKED_DIRS) {
    assert.equal(isNeverWalked(dir), true)
  }
  for (const junk of NEVER_WALKED_JUNK) {
    assert.equal(isNeverWalked(junk), true)
  }
  for (const suffix of NEVER_WALKED_SUFFIXES) {
    assert.equal(isNeverWalked(`file.mts${suffix}`), true)
  }
})

test('isNeverWalked rejects ordinary filenames and non-suffix matches', () => {
  assert.equal(isNeverWalked(''), false)
  assert.equal(isNeverWalked('index.mts'), false)
  assert.equal(isNeverWalked('.gitignore'), false)
  assert.equal(isNeverWalked('file.swp.bak'), false)
  assert.equal(isNeverWalked('cache'), false)
})
