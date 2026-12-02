import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { credentialBindingId } from '../../../../../.vowen/scripts/auth/identity.mts'
import {
  parseCredentialProfile,
  validateCredentialProfile,
} from '../../../../../.vowen/scripts/auth/profile/schema.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialVerificationState,
} from '../../../../../.vowen/scripts/auth/types.mts'

const PRINCIPAL: CredentialLocalPrincipal = {
  id: 'uid:1000',
  username: 'alice',
}

function makeBinding(
  overrides: Partial<CredentialBinding> = {},
): CredentialBinding {
  return {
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
}

function makeRecord(
  bindingOverrides: Partial<CredentialBinding> = {},
  recordOverrides: Omit<Partial<CredentialBindingRecord>, 'binding'> = {},
): CredentialBindingRecord {
  const binding = makeBinding(bindingOverrides)
  return {
    binding,
    bindingId: credentialBindingId(binding),
    state: 'stored',
    ...recordOverrides,
  }
}

function makeProfile(
  overrides: Partial<CredentialProfile> = {},
): CredentialProfile {
  return {
    bindings: [],
    identities: [],
    localPrincipal: PRINCIPAL,
    revision: 0,
    schemaVersion: 1,
    selections: [],
    ...overrides,
  }
}

describe('parseCredentialProfile', () => {
  test('parses valid minimal and rich profiles across all supported variants', () => {
    const minimal = parseCredentialProfile(makeProfile())
    assert.equal(minimal.schemaVersion, 1)
    assert.equal(minimal.revision, 0)
    assert.deepEqual(minimal.bindings, [])
    assert.deepEqual(minimal.identities, [])
    assert.deepEqual(minimal.selections, [])

    const states: CredentialVerificationState[] = [
      'consumer-verified',
      'identity-verified',
      'selected',
      'stored',
    ]
    const b1 = makeRecord(
      {
        definitionId: 'anthropic-api-key',
        scope: 'personal',
        storage: 'fnox',
        subject: { account: 'acct-1', id: 'subj-1', kind: 'user' },
      },
      { referenceRecordId: 'ref-1', state: states[0] },
    )
    const b2 = makeRecord(
      {
        definitionId: 'crates-api-token',
        provider: 'crates',
        purpose: 'api-token',
        realm: 'crates.io',
        scope: 'vowen-security',
        storage: 'managed-keychain',
        subject: { account: 'acct-2', kind: 'service-account' },
      },
      { state: states[1] },
    )
    const b3 = makeRecord(
      {
        definitionId: 'socket-api-token',
        provider: 'socket',
        purpose: 'api-token',
        realm: 'workspace-1',
        scope: 'personal',
        storage: 'managed-keychain',
        subject: { account: 'acct-3', id: 'app-3', kind: 'application' },
      },
      { state: states[2] },
    )
    const b4 = makeRecord(
      {
        definitionId: 'synthetic-api-key',
        provider: 'synthetic',
        purpose: 'api-key',
        realm: 'global',
        scope: 'personal',
        storage: 'fnox',
        subject: { account: 'acct-4', kind: 'user' },
      },
      { state: states[3] },
    )

    const nullProtoRoot = Object.assign(Object.create(null) as object, {
      bindings: [b1, b2, b3, b4],
      identities: [
        {
          provider: 'anthropic',
          subject: { account: 'acct-1', id: 'subj-1', kind: 'user' },
          verifiedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          provider: 'crates',
          subject: { account: 'acct-2', kind: 'service-account' },
        },
      ],
      localPrincipal: PRINCIPAL,
      revision: 3,
      schemaVersion: 1,
      selections: [
        { bindingId: b1.bindingId, definitionId: b1.binding.definitionId },
        { bindingId: b2.bindingId, definitionId: b2.binding.definitionId },
      ],
    })

    const parsed = parseCredentialProfile(nullProtoRoot)
    assert.equal(parsed.revision, 3)
    assert.equal(parsed.bindings.length, 4)
    assert.equal(parsed.bindings[0]?.referenceRecordId, 'ref-1')
    assert.equal(parsed.bindings[1]?.referenceRecordId, undefined)
    assert.equal(parsed.identities.length, 2)
    assert.equal(parsed.identities[0]?.verifiedAt, '2026-01-01T00:00:00.000Z')
    assert.equal(parsed.identities[1]?.verifiedAt, undefined)
    assert.equal(parsed.selections.length, 2)
  })

  test('rejects non-plain-object root and unsupported object keys', () => {
    class CustomClass {
      bindings = []
    }
    for (const invalidRoot of [
      null,
      undefined,
      'str',
      123,
      [],
      new CustomClass(),
    ]) {
      assert.throws(
        () => parseCredentialProfile(invalidRoot),
        /credential profile root/,
      )
    }

    assert.throws(
      () => parseCredentialProfile({ ...makeProfile(), extra: true }),
      /credential profile object keys/,
    )
    assert.throws(
      () =>
        parseCredentialProfile(
          makeProfile({
            localPrincipal: {
              ...PRINCIPAL,
              extra: 1,
            } as unknown as CredentialLocalPrincipal,
          }),
        ),
      /credential profile object keys/,
    )
  })

  test('rejects invalid collections, non-object entries, and bad primitive fields', () => {
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: 'bad',
        }),
      /credential profile bindings/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: ['not-object'],
        }),
      /credential profile binding record/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          identities: 'bad',
        }),
      /credential profile identities/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          identities: [null],
        }),
      /credential profile identity/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          selections: 'bad',
        }),
      /credential profile selections/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          selections: [42],
        }),
      /credential profile selection/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          localPrincipal: 'bad',
        }),
      /credential profile local principal/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [{ ...makeRecord(), binding: null }],
        }),
      /credential profile binding/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [
            {
              ...makeRecord(),
              binding: { ...makeBinding(), subject: [] },
            },
          ],
        }),
      /credential profile subject/,
    )
  })

  test('rejects invalid revision, schemaVersion, strings, and enum values', () => {
    for (const badRevision of ['0', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () =>
          parseCredentialProfile({
            ...makeProfile(),
            revision: badRevision,
          }),
        /credential profile revision/,
      )
    }

    for (const badVersion of [0, 2, '1', undefined]) {
      assert.throws(
        () =>
          parseCredentialProfile({
            ...makeProfile(),
            schemaVersion: badVersion,
          }),
        /credential profile schema version/,
      )
    }

    const baseRecord = makeRecord()
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [{ ...baseRecord, bindingId: 123 }],
        }),
      /credential profile binding ID/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [{ ...baseRecord, referenceRecordId: 123 }],
        }),
      /credential profile reference record ID/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [{ ...baseRecord, state: 'unknown' }],
        }),
      /credential profile binding state/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [
            {
              ...baseRecord,
              binding: { ...makeBinding(), scope: 'org' },
            },
          ],
        }),
      /credential profile scope/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [
            {
              ...baseRecord,
              binding: {
                ...makeBinding(),
                subject: { account: 'a', kind: 'bot' },
              },
            },
          ],
        }),
      /credential profile subject kind/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          bindings: [
            {
              ...baseRecord,
              binding: {
                ...makeBinding(),
                subject: { account: 'a', id: 99, kind: 'user' },
              },
            },
          ],
        }),
      /credential profile subject ID/,
    )
    assert.throws(
      () =>
        parseCredentialProfile({
          ...makeProfile(),
          identities: [
            {
              provider: 'anthropic',
              subject: { account: 'a', kind: 'user' },
              verifiedAt: 123,
            },
          ],
        }),
      /credential profile identity verification time/,
    )
  })
})

describe('validateCredentialProfile', () => {
  test('rejects invalid schemaVersion and revision directly', () => {
    assert.throws(
      () =>
        validateCredentialProfile({
          ...makeProfile(),
          schemaVersion: 2 as unknown as 1,
        }),
      /credential profile schema version/,
    )
    assert.throws(
      () => validateCredentialProfile(makeProfile({ revision: -1 })),
      /credential profile revision/,
    )
    assert.throws(
      () => validateCredentialProfile(makeProfile({ revision: 1.2 })),
      /credential profile revision/,
    )
  })

  test('rejects owner mismatch, invalid/duplicate bindingId, and invalid referenceRecordId', () => {
    const foreignById = makeRecord({
      localPrincipal: { id: 'uid:2000', username: 'alice' },
    })
    assert.throws(
      () => validateCredentialProfile(makeProfile({ bindings: [foreignById] })),
      /Credential profile owner is inconsistent/,
    )

    const foreignByUser = makeRecord({
      localPrincipal: { id: 'uid:1000', username: 'bob' },
    })
    assert.throws(
      () =>
        validateCredentialProfile(makeProfile({ bindings: [foreignByUser] })),
      /Credential profile owner is inconsistent/,
    )

    const validRecord = makeRecord()
    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [{ ...validRecord, bindingId: 'wrong-id' }],
          }),
        ),
      /Credential binding ID is invalid/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [validRecord, validRecord],
          }),
        ),
      /Credential binding ID is invalid/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [makeRecord({}, { referenceRecordId: '' })],
          }),
        ),
      /Invalid credential reference record ID/,
    )
  })

  test('rejects duplicate managed-keychain physical address across distinct bindings', () => {
    const first = makeRecord({
      definitionId: 'crates-api-token',
      provider: 'crates',
      purpose: 'api-token',
      realm: 'crates.io',
      storage: 'managed-keychain',
      subject: { account: 'shared-acct', kind: 'user' },
    })
    const second = makeRecord({
      definitionId: 'crates-api-token',
      provider: 'crates',
      purpose: 'api-token',
      realm: 'crates.io',
      storage: 'managed-keychain',
      subject: { account: 'shared-acct', kind: 'service-account' },
    })
    assert.throws(
      () =>
        validateCredentialProfile(makeProfile({ bindings: [first, second] })),
      /Credential managed address is duplicated/,
    )
  })

  test('rejects invalid identity verification times and duplicate identities', () => {
    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            identities: [
              {
                provider: 'anthropic',
                subject: { account: 'alice', kind: 'user' },
                verifiedAt: 'not-a-timestamp',
              },
            ],
          }),
        ),
      /credential profile identity verification time/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            identities: [
              {
                provider: 'anthropic',
                subject: { account: 'alice', id: 'u1', kind: 'user' },
              },
              {
                provider: 'anthropic',
                subject: { account: 'alice-renamed', id: 'u1', kind: 'user' },
              },
            ],
          }),
        ),
      /credential profile duplicate identity/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            identities: [
              {
                provider: 'anthropic',
                subject: { account: 'alice', kind: 'user' },
              },
              {
                provider: 'anthropic',
                subject: { account: 'alice', kind: 'user' },
              },
            ],
          }),
        ),
      /credential profile duplicate identity/,
    )
  })

  test('rejects duplicate, missing-binding, or definition-mismatched selections', () => {
    const r1 = makeRecord({ definitionId: 'anthropic-api-key' })
    const r2 = makeRecord({
      definitionId: 'synthetic-api-key',
      provider: 'synthetic',
    })

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [r1],
            selections: [
              { bindingId: r1.bindingId, definitionId: 'anthropic-api-key' },
              { bindingId: r1.bindingId, definitionId: 'anthropic-api-key' },
            ],
          }),
        ),
      /Credential selection is invalid/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [r1],
            selections: [
              { bindingId: 'missing-id', definitionId: 'anthropic-api-key' },
            ],
          }),
        ),
      /Credential selection is invalid/,
    )

    assert.throws(
      () =>
        validateCredentialProfile(
          makeProfile({
            bindings: [r1, r2],
            selections: [
              { bindingId: r2.bindingId, definitionId: 'anthropic-api-key' },
            ],
          }),
        ),
      /Credential selection is invalid/,
    )
  })
})
