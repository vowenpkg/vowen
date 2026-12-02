import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  blobHashOf,
  hash as hashOneShot,
  nativeHash,
  verifyBlobHash,
} from '../../../../.vowen/scripts/crypto/hash.mts'

const HASH_MODULE_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/crypto/hash.mts', import.meta.url),
  ),
).href

describe('crypto/hash', () => {
  describe('hash', () => {
    it('matches createHash for sha256 hex of a string', () => {
      const expected = crypto.createHash('sha256').update('hello').digest('hex')
      assert.equal(hashOneShot('sha256', 'hello', 'hex'), expected)
    })

    it('matches createHash for sha512 base64 of a string', () => {
      const expected = crypto
        .createHash('sha512')
        .update('socket')
        .digest('base64')
      assert.equal(hashOneShot('sha512', 'socket', 'base64'), expected)
    })

    it('matches createHash for sha256 base64url of a buffer', () => {
      const buf = Buffer.from([0xde, 0xad, 0xbe, 0xef])
      const expected = crypto
        .createHash('sha256')
        .update(buf)
        .digest('base64url')
      assert.equal(hashOneShot('sha256', buf, 'base64url'), expected)
    })

    it('matches createHash for sha512 hex of an empty string', () => {
      const expected = crypto.createHash('sha512').update('').digest('hex')
      assert.equal(hashOneShot('sha512', '', 'hex'), expected)
    })

    it('produces the canonical sha256 hex digest of "hello"', () => {
      assert.equal(
        hashOneShot('sha256', 'hello', 'hex'),
        '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
      )
    })

    it('handles a moderately large buffer', () => {
      const buf = Buffer.alloc(1024 * 64, 0x42)
      const expected = crypto.createHash('sha512').update(buf).digest('hex')
      assert.equal(hashOneShot('sha512', buf, 'hex'), expected)
    })
  })

  describe('nativeHash', () => {
    it('returns a function on a runtime with crypto.hash', () => {
      assert.equal(typeof nativeHash(), 'function')
    })

    it('returns the same value on subsequent calls (memoized)', () => {
      assert.equal(nativeHash(), nativeHash())
    })
  })

  describe('hash fallback when crypto.hash is unavailable', () => {
    it('falls back to createHash().update().digest() and memoizes undefined', () => {
      const script = [
        "import assert from 'node:assert/strict'",
        "import crypto from 'node:crypto'",
        'delete crypto.hash',
        `const mod = await import(${JSON.stringify(HASH_MODULE_URL)})`,
        'assert.equal(mod.nativeHash(), undefined)',
        'assert.equal(mod.nativeHash(), undefined)',
        "const sha256Hex = crypto.createHash('sha256').update('hello').digest('hex')",
        "assert.equal(mod.hash('sha256', 'hello', 'hex'), sha256Hex)",
        "const sha512Base64 = crypto.createHash('sha512').update('socket').digest('base64')",
        "assert.equal(mod.hash('sha512', 'socket', 'base64'), sha512Base64)",
        'const buf = Buffer.from([1, 2, 3, 4, 5])',
        "const bufHex = crypto.createHash('sha256').update(buf).digest('hex')",
        "assert.equal(mod.hash('sha256', buf, 'hex'), bufHex)",
      ].join('\n')

      const result = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', script],
        { encoding: 'utf8' },
      )
      assert.equal(result.status, 0, result.stderr || result.stdout)
    })
  })

  describe('blobHashOf', () => {
    it('computes Q + base64url(sha256(bytes))', () => {
      const bytes = new TextEncoder().encode('hello')
      const expected =
        'Q' + crypto.createHash('sha256').update(bytes).digest('base64url')
      assert.equal(blobHashOf(bytes), expected)
      assert.equal(
        blobHashOf(bytes),
        'QLPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ',
      )
    })

    it('hashes empty input to the sha256-of-empty address', () => {
      const expected =
        'Q' + crypto.createHash('sha256').update('').digest('base64url')
      assert.equal(blobHashOf(new Uint8Array(0)), expected)
    })

    it('accepts a Buffer and matches the equivalent Uint8Array', () => {
      const buf = Buffer.from([0xde, 0xad, 0xbe, 0xef])
      assert.equal(blobHashOf(buf), blobHashOf(new Uint8Array(buf)))
    })

    it('always returns a 44-char URL-safe base64 value (Q + 43)', () => {
      for (const s of ['', 'a', 'hello', 'x'.repeat(10_000)]) {
        const h = blobHashOf(new TextEncoder().encode(s))
        assert.equal(h.length, 44)
        assert.equal(h[0], 'Q')
        assert.equal(/^Q[A-Za-z0-9_-]{43}$/.test(h), true)
      }
    })

    it('differs for different content', () => {
      const a = blobHashOf(new TextEncoder().encode('a'))
      const b = blobHashOf(new TextEncoder().encode('b'))
      assert.notEqual(a, b)
      assert.equal(a.startsWith('Q'), true)
    })
  })

  describe('verifyBlobHash', () => {
    it('passes when content matches the Q hash', () => {
      const bytes = new TextEncoder().encode('hello')
      assert.doesNotThrow(() => verifyBlobHash(blobHashOf(bytes), bytes))
    })

    it('passes against an independently-constructed hash', () => {
      const bytes = new TextEncoder().encode('integrity')
      const independent =
        'Q' + crypto.createHash('sha256').update(bytes).digest('base64url')
      assert.doesNotThrow(() => verifyBlobHash(independent, bytes))
    })

    it('passes for empty content', () => {
      const empty = new Uint8Array(0)
      assert.doesNotThrow(() => verifyBlobHash(blobHashOf(empty), empty))
    })

    it('passes for an S-prefixed hash sharing the digest body', () => {
      const bytes = new TextEncoder().encode('manifest')
      const sHash = 'S' + blobHashOf(bytes).slice(1)
      assert.doesNotThrow(() => verifyBlobHash(sHash, bytes))
    })

    it('throws on a content mismatch', () => {
      const bytes = new TextEncoder().encode('hello')
      const wrong = blobHashOf(new TextEncoder().encode('goodbye'))
      assert.throws(
        () => verifyBlobHash(wrong, bytes),
        /blob integrity check failed/,
      )
    })

    it('detects a single-byte difference', () => {
      const h = blobHashOf(new TextEncoder().encode('payload-v1'))
      const tampered = new TextEncoder().encode('payload-v2')
      assert.throws(
        () => verifyBlobHash(h, tampered),
        /blob integrity check failed/,
      )
    })

    it('reports the actual computed hash in the error', () => {
      const bytes = new TextEncoder().encode('actual-content')
      const wrong = blobHashOf(new TextEncoder().encode('something-else'))
      assert.throws(
        () => verifyBlobHash(wrong, bytes),
        new RegExp(blobHashOf(bytes)),
      )
    })
  })
})
