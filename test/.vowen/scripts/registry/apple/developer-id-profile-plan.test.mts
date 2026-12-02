import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decideDeveloperIdProfilePlan,
  renderDeveloperIdProfilePlan,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-plan.mts'
import type {
  AppIdentifierState,
  DeveloperIdProfileState,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-plan.mts'

test('decideDeveloperIdProfilePlan refuses when keychain has no unique valid signing identity', () => {
  const decision = decideDeveloperIdProfilePlan({
    appIdentifier: 'ready',
    hasSigningIdentity: false,
    profile: 'ready',
    replace: false,
  })
  assert.deepEqual(decision, {
    kind: 'refuse',
    reason: 'the login keychain has no unique valid Developer ID identity',
  })
})

test('decideDeveloperIdProfilePlan refuses when app identifier or profile state is unreadable or ambiguous', () => {
  const badAppStates: AppIdentifierState[] = ['ambiguous', 'unreadable']
  for (const appIdentifier of badAppStates) {
    assert.deepEqual(
      decideDeveloperIdProfilePlan({
        appIdentifier,
        hasSigningIdentity: true,
        profile: 'absent',
        replace: false,
      }),
      {
        kind: 'refuse',
        reason: 'the Apple portal state is unreadable or ambiguous',
      },
    )
  }

  const badProfileStates: DeveloperIdProfileState[] = [
    'ambiguous',
    'invalid-content',
    'inspection-error',
    'unreadable',
  ]
  for (const profile of badProfileStates) {
    assert.deepEqual(
      decideDeveloperIdProfilePlan({
        appIdentifier: 'ready',
        hasSigningIdentity: true,
        profile,
        replace: true,
      }),
      {
        kind: 'refuse',
        reason: 'the Apple portal state is unreadable or ambiguous',
      },
    )
  }
})

test('decideDeveloperIdProfilePlan reuses when profile is ready', () => {
  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'ready',
      hasSigningIdentity: true,
      profile: 'ready',
      replace: false,
    }),
    { kind: 'reuse' },
  )
  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'absent',
      hasSigningIdentity: true,
      profile: 'ready',
      replace: true,
    }),
    { kind: 'reuse' },
  )
})

test('decideDeveloperIdProfilePlan handles invalid profiles with and without replace', () => {
  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'ready',
      hasSigningIdentity: true,
      profile: 'invalid',
      replace: false,
    }),
    {
      kind: 'refuse',
      reason:
        'the exact profile exists but fails validation; pass --replace to regenerate it',
    },
  )

  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'ready',
      hasSigningIdentity: true,
      profile: 'invalid',
      replace: true,
    }),
    { kind: 'replace', registerAppId: false },
  )

  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'absent',
      hasSigningIdentity: true,
      profile: 'invalid',
      replace: true,
    }),
    { kind: 'replace', registerAppId: true },
  )
})

test('decideDeveloperIdProfilePlan creates when profile is absent', () => {
  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'ready',
      hasSigningIdentity: true,
      profile: 'absent',
      replace: false,
    }),
    { kind: 'create', registerAppId: false },
  )

  assert.deepEqual(
    decideDeveloperIdProfilePlan({
      appIdentifier: 'absent',
      hasSigningIdentity: true,
      profile: 'absent',
      replace: false,
    }),
    { kind: 'create', registerAppId: true },
  )
})

test('renderDeveloperIdProfilePlan renders all decision kinds', () => {
  assert.equal(
    renderDeveloperIdProfilePlan({ kind: 'refuse', reason: 'blocked' }),
    '[refuse] blocked',
  )
  assert.equal(
    renderDeveloperIdProfilePlan({ kind: 'reuse' }),
    '[reuse] the exact Developer ID provisioning profile is valid.',
  )
  assert.equal(
    renderDeveloperIdProfilePlan({ kind: 'replace', registerAppId: false }),
    '[replace] remove the invalid exact profile, generate its replacement, download it, and validate the reread. Pass --drive to execute.',
  )
  assert.equal(
    renderDeveloperIdProfilePlan({ kind: 'create', registerAppId: true }),
    '[create] register the explicit App ID, then generate, download, and validate the Developer ID provisioning profile. Pass --drive to execute.',
  )
  assert.equal(
    renderDeveloperIdProfilePlan({ kind: 'create', registerAppId: false }),
    '[create] generate, download, and validate the Developer ID provisioning profile. Pass --drive to execute.',
  )
})
