import assert from 'node:assert/strict'
import test from 'node:test'

import { buildCsrConfig } from '../../../../../.vowen/scripts/registry/apple/csr.mts'

test('buildCsrConfig formats an OpenSSL CSR config for a valid email', () => {
  const config = buildCsrConfig('release@vowen.dev')
  assert.equal(
    config,
    [
      '[req]',
      'prompt = no',
      'distinguished_name = subject',
      '[subject]',
      'emailAddress = release@vowen.dev',
      'CN = Vowen Inc. Developer ID',
      '',
    ].join('\n'),
  )
})

test('buildCsrConfig rejects invalid subject email addresses', () => {
  for (const invalid of [
    '',
    'not-an-email',
    ' release@vowen.dev',
    `${'a'.repeat(246)}@vowen.dev`,
  ]) {
    assert.throws(
      () => buildCsrConfig(invalid),
      /APPLE_ID must contain an email/,
    )
  }
})
