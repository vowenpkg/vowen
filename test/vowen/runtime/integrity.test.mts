import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeHash,
  equalHashes,
  HashMismatchError,
  parseHash,
  verifyHash,
} from '../../../.vowen/scripts/crypto/integrity.mts'

test('integrity checks compare encodings without confusing hash algorithms', () => {
  const bytes = Buffer.from('vowen')
  for (const algorithm of ['sha256', 'sha384', 'sha512'] as const) {
    const digest = computeHash(bytes, algorithm)
    assert.ok(Object.isFrozen(digest))
    assert.equal(parseHash(digest.sri).hex, digest.hex)
    assert.equal(equalHashes(digest.hex, digest.sri), true)
    verifyHash(bytes, digest.sri)
    assert.throws(
      () => verifyHash(Buffer.from('changed'), digest),
      HashMismatchError,
    )
  }
  assert.equal(
    equalHashes(computeHash(bytes, 'sha256'), computeHash(bytes, 'sha512')),
    false,
  )
  assert.throws(() => parseHash('sha256-aGVsbG8='), TypeError)
  assert.throws(() => parseHash('not-a-hash'), TypeError)
})
