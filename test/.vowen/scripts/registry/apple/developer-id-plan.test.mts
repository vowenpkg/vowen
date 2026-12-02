import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEVELOPER_ID_CERTIFICATE_TYPE_LABEL,
  DEVELOPER_ID_COMMON_NAME,
  DEVELOPER_ID_ORG_NAME,
  decideDeveloperIdCertPlan,
  describeMissingDeveloperIdOption,
  renderDeveloperIdPlan,
  renderDeveloperIdStatus,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-plan.mts'

test('exports expected Developer ID constants', () => {
  assert.equal(DEVELOPER_ID_ORG_NAME, 'Vowen Inc.')
  assert.equal(DEVELOPER_ID_COMMON_NAME, 'Vowen Inc. Developer ID')
  assert.equal(DEVELOPER_ID_CERTIFICATE_TYPE_LABEL, 'Developer ID Application')
})

test('decideDeveloperIdCertPlan skips when keychain already carries an identity', () => {
  const decision = decideDeveloperIdCertPlan({
    allowAdditional: false,
    keychainHasIdentity: true,
    portalRows: 2,
  })
  assert.equal(decision.kind, 'skip')
  assert.match(decision.reason, /login keychain already carries/u)
})

test('decideDeveloperIdCertPlan refuses when portal has rows and allowAdditional is false', () => {
  const decision = decideDeveloperIdCertPlan({
    allowAdditional: false,
    keychainHasIdentity: false,
    portalRows: 1,
  })
  assert.equal(decision.kind, 'refuse')
  assert.match(decision.reason, /already lists 1 Developer ID Application/u)
  assert.match(decision.reason, /--allow-additional/u)
})

test('decideDeveloperIdCertPlan creates when portal has no rows or allowAdditional is true', () => {
  assert.deepEqual(
    decideDeveloperIdCertPlan({
      allowAdditional: false,
      keychainHasIdentity: false,
      portalRows: 0,
    }),
    { kind: 'create' },
  )
  assert.deepEqual(
    decideDeveloperIdCertPlan({
      allowAdditional: true,
      keychainHasIdentity: false,
      portalRows: 1,
    }),
    { kind: 'create' },
  )
})

test('describeMissingDeveloperIdOption distinguishes missing and disabled states', () => {
  const missing = describeMissingDeveloperIdOption({
    optionState: 'missing',
    url: 'https://developer.apple.com/account/resources/certificates/add',
  })
  assert.match(missing, /no Developer ID Application option rendered/u)
  assert.match(missing, /ACCOUNT HOLDER/u)

  const disabled = describeMissingDeveloperIdOption({
    optionState: 'disabled',
    url: 'https://developer.apple.com/account/resources/certificates/add',
  })
  assert.match(disabled, /Developer ID Application option rendered disabled/u)
  assert.match(disabled, /Wanted: the Developer ID Application option/u)
})

test('renderDeveloperIdStatus formats keychain and portal rows side by side', () => {
  const present = renderDeveloperIdStatus({
    keychainHasIdentity: true,
    portalRows: 1,
  })
  assert.equal(
    present,
    [
      'keychain: Developer ID Application (valid)',
      'portal:   1 Developer ID Application certificate(s) listed',
    ].join('\n'),
  )

  const absent = renderDeveloperIdStatus({
    keychainHasIdentity: false,
    portalRows: 0,
  })
  assert.equal(
    absent,
    [
      'keychain: no Developer ID Application identity',
      'portal:   0 Developer ID Application certificate(s) listed',
    ].join('\n'),
  )
})

test('renderDeveloperIdPlan renders skip, refuse, and create decisions', () => {
  assert.equal(
    renderDeveloperIdPlan({ kind: 'skip', reason: 'already present' }),
    '[skip] already present',
  )
  assert.equal(
    renderDeveloperIdPlan({ kind: 'refuse', reason: 'slot cap reached' }),
    '[refuse] slot cap reached',
  )
  const created = renderDeveloperIdPlan({ kind: 'create' })
  assert.match(created, /^\[create\] generate a 2048-bit RSA CSR/u)
  assert.match(created, /Pass --drive to execute\.$/u)
})
