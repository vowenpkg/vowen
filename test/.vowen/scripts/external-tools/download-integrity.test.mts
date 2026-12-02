import assert from 'node:assert/strict'
import test from 'node:test'

import { toolDownloadIntegrity } from '../../../../.vowen/scripts/external-tools/download-integrity.mts'

test('toolDownloadIntegrity converts canonical SHA-256 SRI digests to hex', () => {
  const bytes = Buffer.alloc(32, 0xab)
  const digest = bytes.toString('base64')
  assert.deepEqual(toolDownloadIntegrity(`sha256-${digest}`), {
    sha256: bytes.toString('hex'),
  })
})

test('toolDownloadIntegrity preserves canonical SHA-512 SRI strings', () => {
  const bytes = Buffer.alloc(64, 0xcd)
  const integrity = `sha512-${bytes.toString('base64')}`
  assert.deepEqual(toolDownloadIntegrity(integrity), { integrity })
})

test('toolDownloadIntegrity rejects unsupported formats and algorithms', () => {
  const sha384 = `sha384-${Buffer.alloc(48, 1).toString('base64')}`
  const md5 = `md5-${Buffer.alloc(16, 1).toString('base64')}`
  for (const input of [
    '',
    'not-an-sri',
    sha384,
    md5,
    'sha256-invalid!chars',
    `sha256-${Buffer.alloc(32, 1).toString('base64')} sha512-${Buffer.alloc(64, 2).toString('base64')}`,
  ]) {
    assert.throws(
      () => toolDownloadIntegrity(input),
      /Unsupported tool download integrity/,
    )
  }
})

test('toolDownloadIntegrity rejects wrong byte lengths and non-canonical base64 padding', () => {
  const shortSha256 = `sha256-${Buffer.alloc(31, 1).toString('base64')}`
  const longSha256 = `sha256-${Buffer.alloc(33, 1).toString('base64')}`
  const shortSha512 = `sha512-${Buffer.alloc(32, 1).toString('base64')}`

  // 32 bytes = 256 bits -> 43 base64 chars + '=', with 2 unused padding bits.
  // Setting the last base64 char before '=' to 'B' sets an unused padding bit.
  const canonical32 = Buffer.alloc(32, 0).toString('base64')
  const nonCanonical32 = `sha256-${canonical32.slice(0, -2)}B=`

  for (const input of [shortSha256, longSha256, shortSha512, nonCanonical32]) {
    assert.throws(
      () => toolDownloadIntegrity(input),
      /Invalid tool download integrity digest/,
    )
  }
})
