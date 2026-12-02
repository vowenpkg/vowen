import assert from 'node:assert/strict'
import test from 'node:test'

import { isGitObjectId } from '../../../../.vowen/scripts/git/object-id.mts'

const SHA1 = '0123456789abcdef0123456789abcdef01234567'
const SHA256 =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

test('isGitObjectId accepts full lowercase 40-char SHA-1 and 64-char SHA-256 hex IDs', () => {
  assert.equal(isGitObjectId(SHA1), true)
  assert.equal(isGitObjectId(SHA256), true)
})

test('isGitObjectId rejects abbreviated, uppercase, non-hex, whitespace, and non-string values', () => {
  assert.equal(isGitObjectId(SHA1.slice(0, 7)), false)
  assert.equal(isGitObjectId(SHA1.slice(0, 39)), false)
  assert.equal(isGitObjectId(`${SHA1}a`), false)
  assert.equal(isGitObjectId(SHA256.slice(0, 63)), false)
  assert.equal(isGitObjectId(`${SHA256}a`), false)
  assert.equal(isGitObjectId(SHA1.toUpperCase()), false)
  assert.equal(isGitObjectId(`${SHA1.slice(0, 39)}g`), false)
  assert.equal(isGitObjectId(`${SHA1}\n`), false)
  assert.equal(isGitObjectId(''), false)
  assert.equal(isGitObjectId(null), false)
  assert.equal(isGitObjectId(undefined), false)
  assert.equal(isGitObjectId(42), false)
  assert.equal(isGitObjectId({}), false)
})
