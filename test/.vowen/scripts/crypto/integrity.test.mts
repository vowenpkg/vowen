import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  computeHash,
  computeHashes,
  equalHashes,
  HashMismatchError,
  isChecksum,
  isHex,
  isIntegrity,
  makeHash,
  parseHash,
  parseIntegrity,
  verifyHash,
} from '../../../../.vowen/scripts/crypto/integrity.mts'

const KNOWN_HEX =
  '3620a0fcaf81ecd3aaeccd5965919d90dbc913f4d07a96e11e7cafc2c785054b'
const KNOWN_SRI = 'sha256-NiCg/K+B7NOq7M1ZZZGdkNvJE/TQepbhHnyvwseFBUs='

describe('crypto/integrity', () => {
  describe('isIntegrity', () => {
    it('accepts sha256 SRI', () => {
      assert.equal(isIntegrity(KNOWN_SRI), true)
    })

    it('accepts sha384 SRI', () => {
      assert.equal(isIntegrity('sha384-' + 'A'.repeat(64) + '='), true)
    })

    it('accepts sha512 SRI', () => {
      assert.equal(isIntegrity('sha512-' + 'A'.repeat(86) + '=='), true)
    })

    it('rejects sha1 SRI', () => {
      assert.equal(isIntegrity('sha1-abc=='), false)
    })

    it('rejects md5 SRI', () => {
      assert.equal(isIntegrity('md5-abc=='), false)
    })

    it('rejects hex without algorithm prefix', () => {
      assert.equal(isIntegrity(KNOWN_HEX), false)
    })

    it('rejects empty body', () => {
      assert.equal(isIntegrity('sha256-'), false)
    })

    it('rejects empty string', () => {
      assert.equal(isIntegrity(''), false)
    })

    it('rejects malformed string without dash', () => {
      assert.equal(isIntegrity('sha256NiCg'), false)
    })
  })

  describe('isChecksum', () => {
    it('accepts a canonical sha256 hex digest', () => {
      assert.equal(isChecksum(KNOWN_HEX), true)
    })

    it('accepts uppercase hex', () => {
      assert.equal(isChecksum(KNOWN_HEX.toUpperCase()), true)
    })

    it('rejects 63 chars', () => {
      assert.equal(isChecksum('a'.repeat(63)), false)
    })

    it('rejects 65 chars', () => {
      assert.equal(isChecksum('a'.repeat(65)), false)
    })

    it('rejects non-hex chars', () => {
      assert.equal(isChecksum('z'.repeat(64)), false)
    })

    it('rejects SRI form', () => {
      assert.equal(isChecksum(KNOWN_SRI), false)
    })

    it('rejects empty string', () => {
      assert.equal(isChecksum(''), false)
    })
  })

  describe('parseIntegrity', () => {
    it('extracts algorithm and body from sha256 SRI', () => {
      assert.deepEqual(parseIntegrity(KNOWN_SRI), {
        algorithm: 'sha256',
        body: 'NiCg/K+B7NOq7M1ZZZGdkNvJE/TQepbhHnyvwseFBUs=',
      })
    })

    it('extracts algorithm and body from sha384 SRI', () => {
      const body = 'A'.repeat(64) + '='
      assert.deepEqual(parseIntegrity(`sha384-${body}`), {
        algorithm: 'sha384',
        body,
      })
    })

    it('extracts algorithm and body from sha512 SRI', () => {
      const body = 'A'.repeat(86) + '=='
      assert.deepEqual(parseIntegrity(`sha512-${body}`), {
        algorithm: 'sha512',
        body,
      })
    })

    it('throws on hex without algorithm prefix', () => {
      assert.throws(() => parseIntegrity(KNOWN_HEX), /invalid SRI format/)
    })

    it('throws on sha1 SRI', () => {
      assert.throws(() => parseIntegrity('sha1-abc=='), /invalid SRI format/)
    })

    it('throws on empty body', () => {
      assert.throws(() => parseIntegrity('sha256-'), /invalid SRI format/)
    })
  })

  describe('computeHashes', () => {
    it('computes both sha512 SRI and sha256 hex for known bytes', () => {
      const bytes = Buffer.from('hello world', 'utf8')
      const result = computeHashes(bytes)
      assert.equal(
        result.integrity,
        'sha512-MJ7MSJwS1utMxA9QyQLytNDtd+5RGnx6m808qG1M2G+YndNbxf9JlnDaNCVbRbDP2DDoH2Bdz33FVC6TrpzXbw==',
      )
      assert.equal(
        result.checksum,
        'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
      )
    })

    it('is deterministic across calls', () => {
      const bytes = Buffer.from('test input')
      assert.deepEqual(computeHashes(bytes), computeHashes(bytes))
    })

    it('checksum round-trips through parseHash', () => {
      const bytes = Buffer.from('round trip me', 'utf8')
      const { checksum } = computeHashes(bytes)
      const sri = parseHash(checksum).sri
      assert.equal(parseHash(sri).hex, checksum)
    })

    it('emits sha512 integrity and sha256 checksum', () => {
      const { checksum, integrity } = computeHashes(Buffer.from('x'))
      assert.equal(integrity.startsWith('sha512-'), true)
      assert.match(checksum, /^[a-f0-9]{64}$/)
    })
  })

  describe('parseHash', () => {
    it('parses a sha256 SRI into algorithm, hex, and sri', () => {
      const h = parseHash(KNOWN_SRI)
      assert.equal(h.algorithm, 'sha256')
      assert.equal(h.hex, KNOWN_HEX)
      assert.equal(h.sri, KNOWN_SRI)
    })

    it('infers sha256 from a 64-char hex digest', () => {
      const h = parseHash(KNOWN_HEX)
      assert.equal(h.algorithm, 'sha256')
      assert.equal(h.sri, KNOWN_SRI)
    })

    it('infers sha384 and sha512 from hex length', () => {
      assert.equal(parseHash('a'.repeat(96)).algorithm, 'sha384')
      assert.equal(parseHash('a'.repeat(128)).algorithm, 'sha512')
    })

    it('lowercases hex and re-canonicalizes a Hash object', () => {
      const h = parseHash(KNOWN_HEX.toUpperCase())
      assert.equal(h.hex, KNOWN_HEX)
      assert.deepEqual(parseHash(h), h)
    })

    it('returns a frozen value', () => {
      assert.equal(Object.isFrozen(parseHash(KNOWN_HEX)), true)
    })

    it('throws on a hex digest of unrecognized length', () => {
      assert.throws(() => parseHash('a'.repeat(40)), TypeError)
    })

    it('throws when an SRI body length contradicts its algorithm', () => {
      assert.throws(() => parseHash(`sha512-${KNOWN_SRI.slice(7)}`), TypeError)
    })

    it('throws on garbage input', () => {
      assert.throws(() => parseHash('not-a-hash'), TypeError)
    })

    it('throws on null cast as HashInput', () => {
      assert.throws(() => parseHash(null as unknown as string), TypeError)
    })
  })

  describe('computeHash', () => {
    it('defaults to sha512', () => {
      const h = computeHash(Buffer.from('x'))
      assert.equal(h.algorithm, 'sha512')
      assert.equal(h.sri.startsWith('sha512-'), true)
    })

    it('computes sha256 and sha384 when requested', () => {
      const h256 = computeHash(Buffer.from('hello world', 'utf8'), 'sha256')
      assert.equal(
        h256.hex,
        'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
      )
      const h384 = computeHash(Buffer.from('hello world', 'utf8'), 'sha384')
      assert.equal(h384.algorithm, 'sha384')
      assert.equal(h384.hex.length, 96)
    })

    it('is deterministic', () => {
      const bytes = Buffer.from('determinism')
      assert.deepEqual(computeHash(bytes), computeHash(bytes))
    })
  })

  describe('makeHash', () => {
    it('builds a frozen Hash with both encodings', () => {
      const h = makeHash('sha256', KNOWN_HEX)
      assert.deepEqual(h, {
        algorithm: 'sha256',
        hex: KNOWN_HEX,
        sri: KNOWN_SRI,
      })
      assert.equal(Object.isFrozen(h), true)
    })

    it('lowercases the hex', () => {
      assert.equal(makeHash('sha256', KNOWN_HEX.toUpperCase()).hex, KNOWN_HEX)
    })
  })

  describe('isHex', () => {
    it('accepts recognized digest lengths (64, 96, 128)', () => {
      assert.equal(isHex('a'.repeat(64)), true)
      assert.equal(isHex('a'.repeat(96)), true)
      assert.equal(isHex('a'.repeat(128)), true)
    })

    it('rejects other lengths, non-hex, and SRI', () => {
      assert.equal(isHex('a'.repeat(40)), false)
      assert.equal(isHex('xyz'), false)
      assert.equal(isHex(KNOWN_SRI), false)
    })
  })

  describe('equalHashes', () => {
    it('returns true for the same digest across encodings', () => {
      assert.equal(equalHashes(KNOWN_SRI, KNOWN_HEX), true)
    })

    it('returns false for different digests of the same algorithm', () => {
      assert.equal(equalHashes(KNOWN_HEX, '0'.repeat(64)), false)
    })

    it('returns false across algorithms', () => {
      const bytes = Buffer.from('x')
      const big = computeHash(bytes, 'sha512')
      const small = computeHash(bytes, 'sha256')
      assert.equal(equalHashes(big, small), false)
    })

    it('returns false when Hash objects have mismatched digest byte lengths', () => {
      const malformed = makeHash('sha256', 'aa')
      assert.equal(equalHashes(malformed, KNOWN_HEX), false)
    })

    it('accepts Hash objects on either side', () => {
      assert.equal(equalHashes(parseHash(KNOWN_HEX), KNOWN_SRI), true)
    })

    it('throws on unparseable input', () => {
      assert.throws(() => equalHashes('garbage', KNOWN_HEX), TypeError)
    })
  })

  describe('verifyHash', () => {
    const bytes = Buffer.from('verify me')
    const sha512 = computeHash(bytes, 'sha512')
    const sha384 = computeHash(bytes, 'sha384')
    const sha256 = computeHash(bytes, 'sha256')

    it('accepts a matching sha512 SRI', () => {
      assert.doesNotThrow(() => verifyHash(bytes, sha512.sri))
    })

    it('accepts a matching sha384 SRI', () => {
      assert.doesNotThrow(() => verifyHash(bytes, sha384.sri))
    })

    it('accepts a matching sha256 hex', () => {
      assert.doesNotThrow(() => verifyHash(bytes, sha256.hex))
    })

    it('accepts a matching sha256 SRI', () => {
      assert.doesNotThrow(() => verifyHash(bytes, sha256.sri))
    })

    it('accepts a Hash object and honors its declared algorithm', () => {
      assert.doesNotThrow(() => verifyHash(bytes, sha256))
      assert.doesNotThrow(() => verifyHash(bytes, sha384))
      assert.doesNotThrow(() => verifyHash(bytes, sha512))
    })

    it('throws HashMismatchError when the digest differs', () => {
      const wrong = makeHash('sha512', 'a'.repeat(128))
      assert.throws(() => verifyHash(bytes, wrong), /Hash mismatch/)
    })

    it('throws HashMismatchError when expected Hash has mismatched byte length', () => {
      const shortHash = makeHash('sha256', 'aa')
      assert.throws(() => verifyHash(bytes, shortHash), HashMismatchError)
    })

    it('carries expected and actual as Hash on HashMismatchError', () => {
      assert.throws(
        () => verifyHash(bytes, makeHash('sha256', '0'.repeat(64))),
        err => {
          assert.ok(err instanceof HashMismatchError)
          assert.equal(err.name, 'HashMismatchError')
          assert.equal(err.expected.algorithm, 'sha256')
          assert.equal(err.actual.hex, sha256.hex)
          assert.match(err.message, /Hash mismatch \(sha256\)/)
          return true
        },
      )
    })
  })
})
