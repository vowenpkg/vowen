import assert from 'node:assert/strict'
import os from 'node:os'
import process from 'node:process'
import test from 'node:test'

import {
  assertCredentialBinding,
  assertCredentialCatalogKey,
  assertCredentialProfileOwner,
  assertCredentialSegment,
  assertCredentialSubject,
  canonicalCredentialBinding,
  credentialBindingId,
  credentialBindingsEqual,
  credentialCacheKey,
  currentLocalPrincipal,
} from '../../../../.vowen/scripts/auth/identity.mts'
import type {
  CredentialBinding,
  CredentialProfile,
  CredentialSubject,
} from '../../../../.vowen/scripts/auth/types.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../.vowen/scripts/auth/types.mts'

function makeBinding(
  overrides: Partial<CredentialBinding> = {},
): CredentialBinding {
  return {
    definitionId: 'anthropic-api-key',
    localPrincipal: { id: 'uid:501', username: 'tester' },
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: {
      account: 'tester@example.com',
      id: 'user-123',
      kind: 'user',
    },
    ...overrides,
  }
}

test('assertCredentialCatalogKey accepts valid keys and rejects invalid keys', () => {
  assert.doesNotThrow(() =>
    assertCredentialCatalogKey('anthropic-api-key-2', 'provider'),
  )
  for (const invalid of ['', 'Anthropic', '2fast', 'bad_key', 'bad key']) {
    assert.throws(
      () => assertCredentialCatalogKey(invalid, 'provider'),
      /Invalid credential provider\./,
    )
  }
})

test('assertCredentialSegment accepts printable values and rejects empty or control chars', () => {
  assert.doesNotThrow(() => assertCredentialSegment('global', 'realm'))
  for (const invalid of ['', 'line\nbreak', 'null\u0000byte', 'del\u007f']) {
    assert.throws(
      () => assertCredentialSegment(invalid, 'realm'),
      /Invalid credential realm\./,
    )
  }
})

test('assertCredentialProfileOwner validates matching and mismatching principals', () => {
  const profile: CredentialProfile = {
    bindings: [],
    identities: [],
    localPrincipal: { id: 'uid:501', username: 'tester' },
    revision: 0,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [],
  }

  assert.doesNotThrow(() =>
    assertCredentialProfileOwner(profile, {
      id: 'uid:501',
      username: 'tester',
    }),
  )
  assert.throws(
    () =>
      assertCredentialProfileOwner(profile, {
        id: 'uid:502',
        username: 'tester',
      }),
    /Credential owner mismatch\./,
  )
  assert.throws(
    () =>
      assertCredentialProfileOwner(profile, {
        id: 'uid:501',
        username: 'other',
      }),
    /Credential owner mismatch\./,
  )
})

test('currentLocalPrincipal handles uid, missing getuid, and empty username', t => {
  const uidDescriptor = Object.getOwnPropertyDescriptor(process, 'getuid')
  t.after(() => {
    if (uidDescriptor) {
      Object.defineProperty(process, 'getuid', uidDescriptor)
    }
  })

  t.mock.method(os, 'userInfo', () => ({
    uid: 501,
    gid: 20,
    username: 'alice',
    homedir: '/Users/alice',
    shell: '/bin/zsh',
  }))

  Object.defineProperty(process, 'getuid', {
    value: () => 501,
    configurable: true,
  })
  assert.deepEqual(currentLocalPrincipal(), {
    id: 'uid:501',
    username: 'alice',
  })

  Object.defineProperty(process, 'getuid', {
    value: undefined,
    configurable: true,
  })
  assert.deepEqual(currentLocalPrincipal(), {
    id: 'username:alice',
    username: 'alice',
  })

  t.mock.method(os, 'userInfo', () => ({
    uid: 501,
    gid: 20,
    username: '',
    homedir: '/Users/alice',
    shell: '/bin/zsh',
  }))
  assert.throws(
    () => currentLocalPrincipal(),
    /Invalid credential local principal username\./,
  )
})

test('assertCredentialSubject validates kinds and optional subject id', () => {
  for (const kind of ['application', 'service-account', 'user'] as const) {
    assert.doesNotThrow(() =>
      assertCredentialSubject({ account: 'acct', kind }),
    )
    assert.doesNotThrow(() =>
      assertCredentialSubject({ account: 'acct', id: 'id-1', kind }),
    )
  }
  assert.throws(
    () => assertCredentialSubject({ account: '', kind: 'user' }),
    /Invalid credential subject account\./,
  )
  assert.throws(
    () =>
      assertCredentialSubject({ account: 'acct', id: '\u0001', kind: 'user' }),
    /Invalid credential subject ID\./,
  )
  assert.throws(
    () =>
      assertCredentialSubject({
        account: 'acct',
        kind: 'robot' as CredentialSubject['kind'],
      }),
    /Invalid credential subject kind\./,
  )
})

test('assertCredentialBinding validates scopes and binding fields', () => {
  assert.doesNotThrow(() =>
    assertCredentialBinding(makeBinding({ scope: 'personal' })),
  )
  assert.doesNotThrow(() =>
    assertCredentialBinding(makeBinding({ scope: 'vowen-security' })),
  )
  assert.throws(
    () =>
      assertCredentialBinding(
        makeBinding({ scope: 'invalid' as CredentialBinding['scope'] }),
      ),
    /Invalid credential scope\./,
  )
  assert.throws(
    () => assertCredentialBinding(makeBinding({ definitionId: 'BAD' })),
    /Invalid credential definition ID\./,
  )
  assert.throws(
    () =>
      assertCredentialBinding(
        makeBinding({ localPrincipal: { id: '', username: 'tester' } }),
      ),
    /Invalid credential local principal ID\./,
  )
})

test('canonicalCredentialBinding, credentialBindingId, credentialCacheKey, and credentialBindingsEqual', () => {
  const withId = makeBinding()
  const withoutId = makeBinding({
    subject: { account: 'tester@example.com', kind: 'user' },
  })
  const different = makeBinding({ realm: 'eu' })

  const canonicalWithId = canonicalCredentialBinding(withId)
  const canonicalWithoutId = canonicalCredentialBinding(withoutId)
  assert.notEqual(canonicalWithId, canonicalWithoutId)
  assert.match(canonicalWithId, /21:credential-binding-v1/)

  const id1 = credentialBindingId(withId)
  const id2 = credentialBindingId(makeBinding())
  assert.match(id1, /^[a-f0-9]{64}$/)
  assert.equal(id1, id2)

  assert.equal(credentialBindingsEqual(withId, makeBinding()), true)
  assert.equal(credentialBindingsEqual(withId, different), false)

  const cacheKey1 = credentialCacheKey(withId, 'v1')
  const cacheKey2 = credentialCacheKey(withId, 'v2')
  assert.match(cacheKey1, /^[a-f0-9]{64}$/)
  assert.notEqual(cacheKey1, cacheKey2)
  assert.throws(
    () => credentialCacheKey(withId, ''),
    /Invalid credential storage version\./,
  )
})
