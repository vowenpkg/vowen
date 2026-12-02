import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import {
  assertCredentialProfileOwner,
  credentialRequests,
} from '../../../../.vowen/scripts/auth/request.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from '../../../../.vowen/scripts/auth/types.mts'

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'alice',
}

function makeRecord(
  overrides: Partial<CredentialBinding>,
): CredentialBindingRecord {
  const binding: CredentialBinding = {
    definitionId: 'anthropic-api-key',
    localPrincipal: PRINCIPAL,
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
    scope: 'personal',
    storage: 'fnox',
    subject: { account: 'alice@example.com', kind: 'user' },
    ...overrides,
  }
  return {
    binding,
    bindingId: credentialBindingId(binding),
    state: 'stored',
  }
}

function makeProfile(
  records: readonly CredentialBindingRecord[],
  selections = records.map(record => ({
    bindingId: record.bindingId,
    definitionId: record.binding.definitionId,
  })),
): CredentialProfile {
  return {
    bindings: records,
    identities: [],
    localPrincipal: PRINCIPAL,
    revision: 1,
    schemaVersion: 1,
    selections,
  }
}

describe('credentialRequests', () => {
  test('re-exports assertCredentialProfileOwner and resolves declared environment requests', () => {
    const anthropic = makeRecord({
      definitionId: 'anthropic-api-key',
      provider: 'anthropic',
      purpose: 'api-key',
      realm: 'global',
    })
    const synthetic = makeRecord({
      definitionId: 'synthetic-api-key',
      provider: 'synthetic',
      purpose: 'api-key',
      realm: 'global',
    })
    const profile = makeProfile([anthropic, synthetic])

    assert.doesNotThrow(() => assertCredentialProfileOwner(profile, PRINCIPAL))
    assert.deepEqual(credentialRequests([], profile, PRINCIPAL), [])

    const requests = credentialRequests(
      ['anthropic-api-key', 'synthetic-api-key'],
      profile,
      PRINCIPAL,
    )
    assert.deepEqual(requests, [
      { environment: 'ANTHROPIC_API_KEY', record: anthropic },
      { environment: 'SYNTHETIC_API_KEY', record: synthetic },
    ])
  })

  test('rejects owner mismatch and inconsistent identity groups', () => {
    const profile = makeProfile([makeRecord({})])
    assert.throws(
      () =>
        credentialRequests(['anthropic-api-key'], profile, {
          id: 'uid:2000',
          username: 'bob',
        }),
      /Credential owner mismatch/,
    )

    const fwAccount = makeRecord({
      definitionId: 'fireworks-account-id',
      provider: 'fireworks',
      purpose: 'account-id',
      realm: 'team-a',
    })
    const fwKey = makeRecord({
      definitionId: 'fireworks-api-key',
      provider: 'fireworks',
      purpose: 'api-key',
      realm: 'team-b',
    })
    const inconsistentProfile = makeProfile([fwAccount, fwKey])
    assert.throws(
      () =>
        credentialRequests(
          ['fireworks-account-id'],
          inconsistentProfile,
          PRINCIPAL,
        ),
      /Credential identity group is inconsistent/,
    )
  })

  test('rejects unknown definitions, missing selections, definitions without environment, and duplicate env mappings', () => {
    const anthropic = makeRecord({
      definitionId: 'anthropic-api-key',
      provider: 'anthropic',
      purpose: 'api-key',
      realm: 'global',
    })
    const crates = makeRecord({
      definitionId: 'crates-api-token',
      provider: 'crates',
      purpose: 'api-token',
      realm: 'crates.io',
      storage: 'managed-keychain',
    })
    const profile = makeProfile([anthropic, crates])

    assert.throws(
      () => credentialRequests(['nonexistent-definition'], profile, PRINCIPAL),
      /Credential definition is unavailable/,
    )

    assert.throws(
      () => credentialRequests(['slack-user-token'], profile, PRINCIPAL),
      /Credential selection is missing/,
    )

    assert.throws(
      () => credentialRequests(['crates-api-token'], profile, PRINCIPAL),
      /Credential selection is missing/,
    )

    assert.throws(
      () =>
        credentialRequests(
          ['anthropic-api-key', 'anthropic-api-key'],
          profile,
          PRINCIPAL,
        ),
      /Credential request is ambiguous/,
    )
  })
})
