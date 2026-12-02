import assert from 'node:assert/strict'
import test from 'node:test'

import { withEnvSync } from '../../../../../.vowen/scripts/env/rewire.mts'
import {
  getDeveloperIdIdentityLabel,
  getDeveloperIdSubjectEmail,
  getDeveloperIdTeamId,
  validateDeveloperIdSubjectEmail,
} from '../../../../../.vowen/scripts/registry/apple/identity.mts'

test('getDeveloperIdTeamId returns trimmed 10-character team identifier', () => {
  const result = withEnvSync({ APPLE_TEAM_ID: '  TEAM123456  ' }, () =>
    getDeveloperIdTeamId(),
  )
  assert.equal(result, 'TEAM123456')
})

test('getDeveloperIdTeamId rejects missing or malformed APPLE_TEAM_ID values', () => {
  for (const value of [
    undefined,
    '',
    '   ',
    'SHORT',
    'TOOLONG1234',
    'team123456',
    'TEAM12345!',
  ]) {
    assert.throws(
      () => withEnvSync({ APPLE_TEAM_ID: value }, () => getDeveloperIdTeamId()),
      /APPLE_TEAM_ID must contain a valid team identifier/,
    )
  }
})

test('validateDeveloperIdSubjectEmail accepts valid emails up to 254 chars', () => {
  assert.equal(
    validateDeveloperIdSubjectEmail('release+ci_1@vowen.dev'),
    'release+ci_1@vowen.dev',
  )
  const maxEmail = `${'a'.repeat(244)}@vowen.dev`
  assert.equal(maxEmail.length, 254)
  assert.equal(validateDeveloperIdSubjectEmail(maxEmail), maxEmail)
})

test('validateDeveloperIdSubjectEmail rejects missing, invalid, or oversized emails', () => {
  const overMaxEmail = `${'a'.repeat(245)}@vowen.dev`
  assert.equal(overMaxEmail.length, 255)
  for (const value of [
    undefined,
    '',
    '   ',
    'not-an-email',
    'a@b',
    'a@b.c',
    'release @vowen.dev',
    overMaxEmail,
  ]) {
    assert.throws(
      () => validateDeveloperIdSubjectEmail(value),
      /APPLE_ID must contain an email address/,
    )
  }
})

test('getDeveloperIdSubjectEmail reads and trims APPLE_ID', () => {
  const email = withEnvSync({ APPLE_ID: '  release@vowen.dev  ' }, () =>
    getDeveloperIdSubjectEmail(),
  )
  assert.equal(email, 'release@vowen.dev')

  assert.throws(
    () =>
      withEnvSync({ APPLE_ID: undefined }, () => getDeveloperIdSubjectEmail()),
    /APPLE_ID must contain an email address/,
  )
  assert.throws(
    () =>
      withEnvSync({ APPLE_ID: 'bad-email' }, () =>
        getDeveloperIdSubjectEmail(),
      ),
    /APPLE_ID must contain an email address/,
  )
})

test('getDeveloperIdIdentityLabel formats the Developer ID Application label', () => {
  const label = withEnvSync({ APPLE_TEAM_ID: 'TEAM123456' }, () =>
    getDeveloperIdIdentityLabel(),
  )
  assert.equal(label, 'Developer ID Application: Vowen Inc. (TEAM123456)')

  assert.throws(
    () =>
      withEnvSync({ APPLE_TEAM_ID: undefined }, () =>
        getDeveloperIdIdentityLabel(),
      ),
    /APPLE_TEAM_ID must contain a valid team identifier/,
  )
})
