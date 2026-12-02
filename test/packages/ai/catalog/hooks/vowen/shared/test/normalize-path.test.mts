import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizePath } from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/normalize-path.mts'

test('normalizes separators and dot segments', () => {
  assert.equal(normalizePath('foo\\bar//baz'), 'foo/bar/baz')
  assert.equal(normalizePath('foo/./bar'), 'foo/bar')
  assert.equal(normalizePath('foo/bar/../baz'), 'foo/baz')
  assert.equal(normalizePath('/../../etc'), '/etc')
  assert.equal(normalizePath('foo/../../bar'), '../bar')
  assert.equal(normalizePath(''), '.')
})

test('preserves UNC paths and normalizes Windows namespace prefixes', () => {
  assert.equal(
    normalizePath('\\\\server\\share\\folder\\..\\file'),
    '//server/share/file',
  )
  assert.equal(normalizePath('\\\\?\\C:\\folder\\..\\file'), '//?/C:/file')
  assert.equal(normalizePath('\\\\.\\pipe\\name'), '//pipe/name')
})

test('normalizes drive roots and MSYS paths by platform', () => {
  assert.equal(
    normalizePath('C:\\'),
    process.platform === 'win32' ? 'C:/' : 'C:/',
  )
  assert.equal(
    normalizePath('/c/foo'),
    process.platform === 'win32' ? 'C:/foo' : '/c/foo',
  )
})

test('accepts Buffer and file URL paths', () => {
  assert.equal(normalizePath(Buffer.from('foo\\bar')), 'foo/bar')
  assert.equal(normalizePath(new URL('file:///tmp/foo')), '/tmp/foo')
})
