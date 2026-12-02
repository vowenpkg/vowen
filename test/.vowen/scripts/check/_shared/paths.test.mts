import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  isPathSeparator,
  normalizePath,
} from '../../../../../.vowen/scripts/check/_shared/paths.mts'

describe('check _shared paths', () => {
  it('identifies forward and backward slash character codes', () => {
    assert.equal(isPathSeparator(47), true)
    assert.equal(isPathSeparator(92), true)
    assert.equal(isPathSeparator(46), false)
    assert.equal(isPathSeparator(58), false)
  })

  it('re-exports normalizePath for string, Buffer, and URL inputs', () => {
    assert.equal(normalizePath('a\\b\\..\\c'), 'a/c')
    assert.equal(normalizePath(Buffer.from('/foo//bar/')), '/foo/bar')
    assert.equal(normalizePath(new URL('file:///tmp/example')), '/tmp/example')
  })
})
