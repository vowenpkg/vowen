import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCredentialAddress,
  decodeCredentialAddressSegment,
  encodeCredentialAddressSegment,
} from '../../../../.vowen/scripts/auth/binding.mts'
import type { CredentialBinding } from '../../../../.vowen/scripts/auth/types.mts'

function makeBinding(
  overrides: Partial<CredentialBinding> = {},
): CredentialBinding {
  return {
    definitionId: 'anthropic-api-key',
    localPrincipal: { id: 'uid:501', username: 'alice' },
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'alice@example.com', kind: 'user' },
    ...overrides,
  }
}

test('encodeCredentialAddressSegment preserves safe bytes and percent-encodes unsafe and UTF-8 bytes', () => {
  assert.equal(encodeCredentialAddressSegment('Az09._-'), 'Az09._-')
  assert.equal(
    encodeCredentialAddressSegment('org/team space!~%'),
    'org%2Fteam%20space%21~%25'.replace('~', '%7E'),
  )
  assert.equal(encodeCredentialAddressSegment('café'), 'caf%C3%A9')

  assert.throws(
    () => encodeCredentialAddressSegment(''),
    /Invalid credential address segment/u,
  )
  assert.throws(
    () => encodeCredentialAddressSegment('bad\nvalue'),
    /Invalid credential address segment/u,
  )
})

test('decodeCredentialAddressSegment round-trips valid encoded segments and rejects noncanonical or malformed values', () => {
  const samples = ['simple_value-1.0', 'org/team space!~%', 'café/tenant']
  for (const sample of samples) {
    const encoded = encodeCredentialAddressSegment(sample)
    assert.equal(decodeCredentialAddressSegment(encoded), sample)
  }

  const invalidSegments = [
    '',
    'bad\u0000segment',
    '%ZZ',
    '%E0%A4',
    '%2f',
    '%41',
    'a/b',
    'a!b',
    '%00',
    '%1F',
  ]
  for (const invalid of invalidSegments) {
    assert.throws(
      () => decodeCredentialAddressSegment(invalid),
      /Invalid credential address segment/u,
    )
  }
})

test('buildCredentialAddress encodes segments and validates binding', () => {
  const address = buildCredentialAddress(
    makeBinding({
      localPrincipal: { id: 'uid:501', username: 'alice/dev' },
      realm: 'workspace café',
      scope: 'vowen-security',
      subject: { account: 'bot@example.com', kind: 'service-account' },
    }),
  )

  assert.deepEqual(address, {
    account: 'bot@example.com',
    service:
      'alice%2Fdev/vowen-security/anthropic/workspace%20caf%C3%A9/api-key',
  })

  assert.throws(
    () =>
      buildCredentialAddress(
        makeBinding({
          definitionId: 'Invalid_ID',
        }),
      ),
    /Invalid credential definition ID/u,
  )
})
