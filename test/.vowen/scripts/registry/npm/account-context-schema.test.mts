import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Value } from '@sinclair/typebox/value'

import { StagedPackagesContextSchema } from '../../../../../.vowen/scripts/registry/npm/access-context-schema.mts'
import {
  AccountInventorySchema,
  AlertBannerSchema,
  BillingContextSchema,
  GranularTokenContextSchema,
  InventoryEntrySchema,
  MembershipSchema,
  OrgTeamsContextSchema,
  SettingsEnvelopeSchema,
  SettingsProfileContextSchema,
  TfaDevicesSchema,
  TokensContextSchema,
  contextSchemaFor,
  validateSettingsContext,
} from '../../../../../.vowen/scripts/registry/npm/account-context-schema.mts'

describe('account-context-schema schemas', () => {
  it('validates SettingsEnvelopeSchema, TokensContextSchema, BillingContextSchema, and OrgTeamsContextSchema', () => {
    const validEnvelope = {
      auditLogEnabled: true,
      email: 'user@example.com',
      extra: 'allowed',
      stagedPublishingEnabled: false,
      userEmailVerified: true,
    }
    for (const schema of [
      SettingsEnvelopeSchema,
      TokensContextSchema,
      BillingContextSchema,
      OrgTeamsContextSchema,
    ]) {
      assert.equal(Value.Check(schema, {}), true)
      assert.equal(Value.Check(schema, validEnvelope), true)
      assert.equal(Value.Check(schema, { auditLogEnabled: 'yes' }), false)
    }
  })

  it('validates TfaDevicesSchema, MembershipSchema, and AlertBannerSchema', () => {
    assert.equal(Value.Check(TfaDevicesSchema, {}), true)
    assert.equal(
      Value.Check(TfaDevicesSchema, {
        mode: 'auth-and-writes',
        totp: { pending: false },
        webauthn: [],
      }),
      true,
    )
    assert.equal(Value.Check(TfaDevicesSchema, { webauthn: 'none' }), false)

    assert.equal(
      Value.Check(MembershipSchema, {
        org: { name: 'vowen', tfa_enforced: true },
        role: 'owner',
      }),
      true,
    )
    assert.equal(
      Value.Check(MembershipSchema, { org: { name: 'vowen' } }),
      false,
    )

    assert.equal(Value.Check(AlertBannerSchema, {}), true)
    assert.equal(
      Value.Check(AlertBannerSchema, {
        id: 'bypass2fa-gat-deprecation-2026',
        level: 'warning',
        message: 'Deprecating bypass2fa tokens',
      }),
      true,
    )
    assert.equal(Value.Check(AlertBannerSchema, { level: 123 }), false)
  })

  it('validates SettingsProfileContextSchema and GranularTokenContextSchema', () => {
    assert.equal(Value.Check(SettingsProfileContextSchema, {}), true)
    assert.equal(
      Value.Check(SettingsProfileContextSchema, {
        alertBanners: [{ id: 'banner-1', level: 'info', message: 'hi' }],
        auditLogEnabled: true,
        isAddingNewTotpDeprecated: true,
        memberships: {
          objects: [{ org: { name: 'acme' }, role: 'developer' }],
          total: 1,
        },
        stagedPublishingEnabled: true,
        tfaDevices: { mode: 'auth-and-writes', webauthn: [] },
        tfaEnabled: true,
        user: { name: 'jdalton' },
      }),
      true,
    )
    assert.equal(
      Value.Check(SettingsProfileContextSchema, { user: { name: 42 } }),
      false,
    )

    assert.equal(Value.Check(GranularTokenContextSchema, {}), true)
    assert.equal(
      Value.Check(GranularTokenContextSchema, {
        expires: null,
        name: 'ci-token',
        orgsPermission: 'No access',
        packagesAndScopesPermission: 'Read only',
        selectedScopes: ['@vowen'],
        token: 'npm_a***z',
      }),
      true,
    )
    assert.equal(
      Value.Check(GranularTokenContextSchema, { selectedScopes: 'all' }),
      false,
    )
  })

  it('validates InventoryEntrySchema and AccountInventorySchema', () => {
    assert.equal(
      Value.Check(InventoryEntrySchema, {
        context: { email: 'a@b.c' },
        id: 'profile',
        status: 200,
        url: 'https://www.npmjs.com/settings/user/profile',
      }),
      true,
    )
    assert.equal(
      Value.Check(InventoryEntrySchema, {
        error: 'timeout',
        id: 'billing',
        status: 504,
        url: 'https://www.npmjs.com/settings/user/billing',
      }),
      true,
    )
    assert.equal(Value.Check(InventoryEntrySchema, { id: 'profile' }), false)

    assert.equal(
      Value.Check(AccountInventorySchema, {
        account: 'jdalton',
        entries: [
          {
            id: 'profile',
            status: 200,
            url: 'https://www.npmjs.com/settings/user/profile',
          },
        ],
        findings: ['no hardware key enrolled'],
        posture: {
          auditLogEnabled: undefined,
          orgRoles: [{ org: 'acme', role: 'owner' }],
        },
      }),
      true,
    )
    assert.equal(
      Value.Check(AccountInventorySchema, {
        account: 'jdalton',
        entries: [],
        findings: [],
        posture: { orgRoles: [{ org: 'acme' }] },
      }),
      false,
    )
  })
})

describe('contextSchemaFor', () => {
  it('maps each modelled pageId and colon-suffixed sub-id to its schema', () => {
    assert.equal(contextSchemaFor('billing'), BillingContextSchema)
    assert.equal(contextSchemaFor('granular-token'), GranularTokenContextSchema)
    assert.equal(
      contextSchemaFor('granular-token:tok-123'),
      GranularTokenContextSchema,
    )
    assert.equal(contextSchemaFor('org-teams'), OrgTeamsContextSchema)
    assert.equal(contextSchemaFor('org-teams:my-org'), OrgTeamsContextSchema)
    assert.equal(contextSchemaFor('profile'), SettingsProfileContextSchema)
    assert.equal(
      contextSchemaFor('staged-packages'),
      StagedPackagesContextSchema,
    )
    assert.equal(contextSchemaFor('tokens'), TokensContextSchema)
  })

  it('returns undefined for unmodelled or empty pageIds', () => {
    assert.equal(contextSchemaFor('security'), undefined)
    assert.equal(contextSchemaFor(''), undefined)
  })
})

describe('validateSettingsContext', () => {
  it('treats unmodelled pages as ok with unmodelled: true', () => {
    assert.deepEqual(validateSettingsContext('security', { anything: 1 }), {
      errors: [],
      ok: true,
      unmodelled: true,
    })
  })

  it('validates conforming payloads with ok: true and unmodelled: false', () => {
    assert.deepEqual(
      validateSettingsContext('billing', { auditLogEnabled: true }),
      { errors: [], ok: true, unmodelled: false },
    )
    assert.deepEqual(
      validateSettingsContext('org-teams:acme', { email: 'a@b.c' }),
      { errors: [], ok: true, unmodelled: false },
    )
    assert.deepEqual(
      validateSettingsContext('staged-packages', {
        stagedVersions: { objects: [], total: 0 },
      }),
      { errors: [], ok: true, unmodelled: false },
    )
  })

  it('collects formatted errors with field paths and root fallback', () => {
    const fieldResult = validateSettingsContext('profile', {
      tfaEnabled: 'not-a-boolean',
    })
    assert.equal(fieldResult.ok, false)
    assert.equal(fieldResult.unmodelled, false)
    assert.ok(fieldResult.errors.length > 0)
    assert.ok(fieldResult.errors[0]?.startsWith('/tfaEnabled: '))

    const rootResult = validateSettingsContext('tokens', null)
    assert.equal(rootResult.ok, false)
    assert.equal(rootResult.unmodelled, false)
    assert.ok(rootResult.errors.length > 0)
    assert.ok(rootResult.errors[0]?.startsWith('/: '))
  })
})
