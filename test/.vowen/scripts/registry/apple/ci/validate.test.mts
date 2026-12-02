import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decodeAppleSigningCertificate,
  parseAppleKeychainSearchList,
} from '../../../../../../.vowen/scripts/registry/apple/ci/validate.mts'

test('parseAppleKeychainSearchList returns empty array for blank output', () => {
  assert.deepEqual(parseAppleKeychainSearchList(''), [])
  assert.deepEqual(parseAppleKeychainSearchList('   \r\n\t  '), [])
})

test('parseAppleKeychainSearchList parses quoted paths and escaped characters', () => {
  const stdout = [
    '    "/Users/runner/Library/Keychains/login.keychain-db"',
    '    "/Users/runner/Library/Keychains/my\\"quote\\\\slash.keychain-db"',
    '',
  ].join('\r\n')

  assert.deepEqual(parseAppleKeychainSearchList(stdout), [
    '/Users/runner/Library/Keychains/login.keychain-db',
    '/Users/runner/Library/Keychains/my"quote\\slash.keychain-db',
  ])

  assert.deepEqual(
    parseAppleKeychainSearchList('"/Library/Keychains/System.keychain"'),
    ['/Library/Keychains/System.keychain'],
  )
})

test('parseAppleKeychainSearchList rejects malformed, relative, control, and duplicate entries', () => {
  const invalidInputs = [
    '/Users/runner/Library/Keychains/login.keychain-db',
    '"/Users/runner/Library/Keychains/login.keychain-db" extra',
    '"/Users/runner/Library/Keychains/bad\\nescape.keychain-db"',
    '""',
    '"relative/login.keychain-db"',
    '"/Users/runner/Library/Keychains/bad\u0007.keychain-db"',
    '"/Users/runner/Library/Keychains/bad\u007f.keychain-db"',
    [
      '"/Users/runner/Library/Keychains/login.keychain-db"',
      '"/Users/runner/Library/Keychains/login.keychain-db"',
    ].join('\n'),
  ]

  for (const input of invalidInputs) {
    assert.throws(
      () => parseAppleKeychainSearchList(input),
      /Invalid Apple keychain search list\./,
    )
  }
})

test('decodeAppleSigningCertificate decodes valid base64 payloads', () => {
  const payload = Buffer.from('mock-p12-certificate-bytes')
  const decoded = decodeAppleSigningCertificate(payload.toString('base64'))
  assert.deepEqual(decoded, payload)

  const maxExact = Buffer.alloc(16 * 1024 * 1024, 0x41)
  const decodedMax = decodeAppleSigningCertificate(maxExact.toString('base64'))
  assert.equal(decodedMax.length, 16 * 1024 * 1024)
})

test('decodeAppleSigningCertificate rejects invalid, non-canonical, and oversized payloads', () => {
  const maxBase64Length = Math.ceil((16 * 1024 * 1024) / 3) * 4

  const invalidPayloads = [
    '',
    'abc',
    'ab=c',
    'abc!',
    // Valid base64 alphabet/padding, but non-canonical trailing bits.
    'AB==',
    // Exceeds MAX_CERTIFICATE_BASE64_LENGTH.
    'A'.repeat(maxBase64Length + 4),
    // Within MAX_CERTIFICATE_BASE64_LENGTH (22,369,624 chars), decodes to 16,777,218 > 16 MiB.
    'A'.repeat(maxBase64Length),
  ]

  for (const payload of invalidPayloads) {
    assert.throws(
      () => decodeAppleSigningCertificate(payload),
      /Invalid Apple signing certificate data\./,
    )
  }
})
