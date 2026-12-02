import assert from 'node:assert/strict'
import test from 'node:test'

import {
  hasTotpOnlyRecoveryRisk,
  OMITTED,
  readAccountPosture,
  REDACTED,
  redactContext,
  SETTINGS_PAGES,
  settingsPageUrl,
} from '../../../../../../.vowen/scripts/registry/npm/account/inventory.mts'

test('re-exports redaction constants and defense-in-depth redactContext', () => {
  assert.equal(REDACTED, '[redacted]')
  assert.equal(OMITTED, '[omitted]')
  assert.deepEqual(
    redactContext({
      token: 'secret-value',
      chunks: ['a', 'b'],
      auditLogEnabled: true,
    }),
    Object.assign(Object.create(null), {
      token: REDACTED,
      chunks: OMITTED,
      auditLogEnabled: true,
    }),
  )
})

test('SETTINGS_PAGES defines distinct user and org settings pages', () => {
  assert.deepEqual(
    SETTINGS_PAGES.map(page => ({ id: page.id, scope: page.scope })),
    [
      { id: 'profile', scope: 'user' },
      { id: 'staged-packages', scope: 'user' },
      { id: 'billing', scope: 'user' },
      { id: 'org-teams', scope: 'org' },
    ],
  )
  for (const page of SETTINGS_PAGES) {
    assert.ok(page.path.includes('<account>'))
    assert.ok(page.reads.length > 0)
  }
})

test('settingsPageUrl percent-encodes account names and preserves $ patterns', () => {
  const profile = SETTINGS_PAGES.find(page => page.id === 'profile')!
  const orgTeams = SETTINGS_PAGES.find(page => page.id === 'org-teams')!

  assert.equal(
    settingsPageUrl('https://www.npmjs.com', profile, 'alice'),
    'https://www.npmjs.com/settings/alice/profile',
  )
  assert.equal(
    settingsPageUrl('https://www.npmjs.com', orgTeams, '@scope/evil/../../x'),
    'https://www.npmjs.com/settings/%40scope%2Fevil%2F..%2F..%2Fx/teams',
  )
  assert.equal(
    settingsPageUrl('https://www.npmjs.com', profile, 'a$&b'),
    'https://www.npmjs.com/settings/a%24%26b/profile',
  )
})

test('readAccountPosture extracts posture fields and tolerates malformed shapes', () => {
  assert.deepEqual(
    readAccountPosture({
      auditLogEnabled: true,
      stagedPublishingEnabled: false,
      isAddingNewTotpDeprecated: true,
      tfaDevices: {
        mode: 'auth-and-writes',
        webauthn: [{ id: 'key-1' }, { id: 'key-2' }],
      },
      memberships: {
        objects: [
          { org: { name: 'acme' }, role: 'owner' },
          { org: { name: 'beta' }, role: 'developer' },
          null,
          'bad-entry',
          { org: 'not-an-object', role: 'owner' },
          { org: { name: 123 }, role: 'owner' },
          { org: { name: 'missing-role' } },
          { org: { name: 'bad-role' }, role: 42 },
        ],
      },
    }),
    {
      auditLogEnabled: true,
      orgRoles: [
        { org: 'acme', role: 'owner' },
        { org: 'beta', role: 'developer' },
      ],
      stagedPublishingEnabled: false,
      totpEnrollmentClosed: true,
      twoFactorMode: 'auth-and-writes',
      webauthnDeviceCount: 2,
    },
  )

  assert.deepEqual(
    readAccountPosture({
      auditLogEnabled: 'yes',
      stagedPublishingEnabled: 1,
      isAddingNewTotpDeprecated: null,
      tfaDevices: ['not', 'a', 'record'],
      memberships: { objects: 'not-an-array' },
    }),
    {
      auditLogEnabled: undefined,
      orgRoles: [],
      stagedPublishingEnabled: undefined,
      totpEnrollmentClosed: undefined,
      twoFactorMode: undefined,
      webauthnDeviceCount: undefined,
    },
  )

  assert.deepEqual(
    readAccountPosture({
      tfaDevices: { mode: 99, webauthn: 'none' },
      memberships: null,
    }),
    {
      auditLogEnabled: undefined,
      orgRoles: [],
      stagedPublishingEnabled: undefined,
      totpEnrollmentClosed: undefined,
      twoFactorMode: undefined,
      webauthnDeviceCount: undefined,
    },
  )
})

test('hasTotpOnlyRecoveryRisk flags only closed TOTP with zero WebAuthn devices', () => {
  assert.equal(
    hasTotpOnlyRecoveryRisk({
      auditLogEnabled: true,
      orgRoles: [],
      stagedPublishingEnabled: true,
      totpEnrollmentClosed: true,
      twoFactorMode: 'auth-and-writes',
      webauthnDeviceCount: 0,
    }),
    true,
  )

  assert.equal(
    hasTotpOnlyRecoveryRisk({
      auditLogEnabled: true,
      orgRoles: [],
      stagedPublishingEnabled: true,
      totpEnrollmentClosed: true,
      twoFactorMode: 'auth-and-writes',
      webauthnDeviceCount: 1,
    }),
    false,
  )

  assert.equal(
    hasTotpOnlyRecoveryRisk({
      auditLogEnabled: undefined,
      orgRoles: [],
      stagedPublishingEnabled: undefined,
      totpEnrollmentClosed: false,
      twoFactorMode: undefined,
      webauthnDeviceCount: 0,
    }),
    false,
  )

  assert.equal(
    hasTotpOnlyRecoveryRisk({
      auditLogEnabled: undefined,
      orgRoles: [],
      stagedPublishingEnabled: undefined,
      totpEnrollmentClosed: true,
      twoFactorMode: undefined,
      webauthnDeviceCount: undefined,
    }),
    false,
  )
})
