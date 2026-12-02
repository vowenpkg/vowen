import assert from 'node:assert/strict'
import test from 'node:test'

import {
  inventoryPrincipal,
  inventoryProjectionKeys,
  projectInventoryContext,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/projection.mts'
import {
  INVENTORY_BOUNDS,
  REDACTED,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/redaction.mts'

function syntheticNpmToken(): string {
  return `npm_${'q7w8e9'.repeat(6)}`
}

test('inventoryProjectionKeys returns sorted schema keys including context', () => {
  const keys = inventoryProjectionKeys()
  assert.ok(keys.includes('context'))
  assert.ok(keys.includes('tfaDevices'))
  assert.ok(keys.includes('oidcConnections'))
  assert.ok(keys.includes('stagedVersions'))
  assert.ok(keys.includes('packument'))
  assert.deepEqual(keys, [...keys].toSorted())
})

test('inventoryPrincipal validates npm user and org names and rejects self/invalid', () => {
  assert.equal(inventoryPrincipal('alice'), 'alice')
  assert.equal(inventoryPrincipal('acme-org.1_2'), 'acme-org.1_2')
  assert.equal(inventoryPrincipal('a'.repeat(214)), 'a'.repeat(214))
  assert.equal(inventoryPrincipal('a'.repeat(215)), undefined)
  assert.equal(inventoryPrincipal('self'), undefined)
  assert.equal(inventoryPrincipal(''), undefined)
  assert.equal(inventoryPrincipal('.leadingdot'), undefined)
  assert.equal(inventoryPrincipal('bad/slash'), undefined)
  assert.equal(inventoryPrincipal(123), undefined)
  assert.equal(inventoryPrincipal(null), undefined)
})

test('projectInventoryContext projects a complete profile context cleanly', () => {
  const result = projectInventoryContext('profile', {
    context: {
      auditLogEnabled: true,
      stagedPublishingEnabled: false,
      user: { name: 'alice', extra: 'dropped' },
      userEmailVerified: true,
      isAddingNewTotpDeprecated: true,
      tfaEnabled: true,
      tfaDevices: {
        mode: 'auth-and-writes',
        totp: { pending: false },
        webauthn: [{}],
      },
      memberships: {
        total: 1,
        objects: [{ org: { name: 'acme', tfa_enforced: true }, role: 'owner' }],
      },
      ignoredTopLevel: 'dropped',
    },
  })

  assert.equal(result.recognized, true)
  assert.equal(result.complete, true)
  assert.deepEqual(result.diagnostics, [])
  assert.equal(Object.getPrototypeOf(result), null)
  assert.deepEqual(result.context['memberships'], {
    __proto__: null,
    objects: [
      {
        __proto__: null,
        org: { __proto__: null, name: 'acme', tfa_enforced: true },
        role: 'owner',
      },
    ],
    total: 1,
  })
  assert.equal('ignoredTopLevel' in result.context, false)
})

test('projectInventoryContext handles staged-packages, access, versions, and unsupported pages', () => {
  const staged = projectInventoryContext('staged-packages', {
    stagedVersions: {
      total: 1,
      objects: [{ name: '@acme/pkg', version: '1.0.0', stageId: 'stg-1' }],
    },
    approvedStageId: 'stg-0',
    failedApproveStageId: 'stg-x',
  })
  assert.equal(staged.recognized, true)
  assert.equal(staged.complete, true)
  assert.deepEqual(staged.diagnostics, [])

  const access = projectInventoryContext('access', {
    package: '@acme/pkg',
    canEditPackage: true,
    oidcPermissionsEnabled: true,
    formData: {
      'package-settings': {
        private: { value: true },
        publishingAccess: { value: 'require-2fa-or-automation' },
      },
    },
    oidcConnections: [
      {
        config: {
          durable_ids: {
            repository_id: null,
            repository_owner_id: '123',
          },
          environment_name: null,
          repository_name: 'repo',
          repository_owner: 'acme',
          workflow: 'release.yml',
        },
        config_id: 'cfg-1',
        created: '2026-01-01',
        deleted: null,
        permissions: ['read'],
        publisher: 'github',
        updated: '2026-01-02',
      },
    ],
  })
  assert.equal(access.recognized, true)
  assert.equal(access.complete, true)
  assert.deepEqual(access.diagnostics, [])

  const versions = projectInventoryContext('versions', {
    package: '@acme/pkg',
    versions: [
      {
        version: '1.0.0',
        status: 'published',
        versionStatus: 'active',
        stageId: 's1',
      },
    ],
    packument: {
      name: '@acme/pkg',
      distTags: { latest: '1.0.0', staged: '1.0.1' },
    },
  })
  assert.equal(versions.recognized, false)
  assert.equal(versions.complete, false)
  assert.deepEqual(versions.diagnostics, ['unsupported-page-schema'])

  const orgTeams = projectInventoryContext('org-teams:acme', {
    auditLogEnabled: true,
  })
  assert.equal(orgTeams.recognized, false)
  assert.deepEqual(orgTeams.diagnostics, ['unsupported-page-schema'])

  const billing = projectInventoryContext('billing', {
    user: { name: 'alice' },
  })
  assert.equal(billing.recognized, false)
  assert.deepEqual(billing.diagnostics, ['unsupported-page-schema'])

  const unknownPage = projectInventoryContext('mystery', {
    user: { name: 'alice' },
  })
  assert.equal(unknownPage.recognized, false)
  assert.deepEqual(unknownPage.diagnostics, ['schema-drift'])
})

test('projectInventoryContext reports malformed fields, row errors, pagination, truncation, and credential leaks', () => {
  // Malformed primitives, arrays, objects, and row checks on profile
  const badProfile = projectInventoryContext('profile', {
    auditLogEnabled: 'not-bool',
    user: ['not-an-object'],
    tfaDevices: {
      mode: 'auth-only',
      webauthn: 'not-an-array',
    },
    memberships: {
      total: Number.NaN,
      objects: [{ org: { name: 'self' }, role: 'owner' }],
    },
  })
  assert.equal(badProfile.recognized, true)
  assert.equal(badProfile.complete, false)
  assert.ok(badProfile.diagnostics.includes('malformed-field'))
  assert.ok(badProfile.diagnostics.includes('membership-pagination-unproven'))

  // Bad staged-packages rows + pagination mismatch
  const badStaged = projectInventoryContext('staged-packages', {
    stagedVersions: {
      total: 2,
      objects: [{ version: '1.0.0' }],
    },
  })
  assert.equal(badStaged.recognized, true)
  assert.ok(badStaged.diagnostics.includes('malformed-field'))
  assert.ok(badStaged.diagnostics.includes('staged-pagination-unproven'))

  // Bad access rows + malformed array items + credential-shaped field + array truncation
  const overLimitPermissions = Array.from(
    { length: INVENTORY_BOUNDS.array + 2 },
    (_, i) => (i === 0 ? 123 : 'perm'),
  )
  const badAccess = projectInventoryContext('access', {
    package: syntheticNpmToken(),
    oidcConnections: [
      {
        config: {
          repository_owner: 'acme',
          repository_name: 42,
          workflow: 'ci.yml',
        },
        permissions: overLimitPermissions,
      },
    ],
  })
  assert.equal(badAccess.recognized, true)
  assert.ok(badAccess.diagnostics.includes('malformed-field'))
  assert.ok(badAccess.diagnostics.includes('projection-limit'))
  assert.ok(badAccess.diagnostics.includes('credential-shaped-field'))
  assert.equal(badAccess.context['package'], REDACTED)

  // Unrecognized profile + undefined/null payload fallback
  const empty = projectInventoryContext('profile', undefined)
  assert.equal(empty.recognized, false)
  assert.equal(empty.complete, false)
  assert.ok(empty.diagnostics.includes('schema-drift'))
  assert.ok(empty.diagnostics.includes('membership-pagination-unproven'))
})
