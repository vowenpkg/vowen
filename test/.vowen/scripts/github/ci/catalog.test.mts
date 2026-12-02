import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CI_CREDENTIAL_ORGANIZATION,
  CI_SECRET_CREDENTIALS,
  CI_SECRET_NAMES,
  CI_SECRET_ONLY_CREDENTIALS,
  CI_SECRET_ONLY_NAMES,
  CI_VARIABLE_FALLBACK_NAMES,
  CI_VARIABLE_NAMES,
  CI_VARIABLE_VALUES,
} from '../../../../../.vowen/scripts/github/ci/catalog.mts'

test('CI credential catalog exposes organization, secrets, and fallback variables', () => {
  assert.equal(CI_CREDENTIAL_ORGANIZATION, 'example-org')
  assert.ok(CI_SECRET_CREDENTIALS.length > 0)
  assert.deepEqual(CI_VARIABLE_FALLBACK_NAMES, [
    'APPLE_ID',
    'APPLE_TEAM_ID',
    'VOWEN_ACTIONS_CLIENT_ID',
    'VOWEN_PR_APP_ID',
    'VOWEN_PR_CLIENT_ID',
    'VOWEN_RELEASE_APP_ID',
    'VOWEN_RELEASE_CLIENT_ID',
  ])
})

test('CI_SECRET_ONLY_CREDENTIALS and CI_SECRET_ONLY_NAMES exclude variable fallbacks', () => {
  assert.deepEqual(
    CI_SECRET_ONLY_NAMES,
    CI_SECRET_ONLY_CREDENTIALS.map(c => c.name),
  )
  for (const name of CI_SECRET_ONLY_NAMES) {
    assert.equal(CI_VARIABLE_FALLBACK_NAMES.includes(name), false)
  }
  assert.ok(CI_SECRET_ONLY_NAMES.includes('VOWEN_PR_APP_PRIVATE_KEY'))
  assert.equal(CI_SECRET_ONLY_NAMES.includes('VOWEN_PR_CLIENT_ID'), false)
})

test('CI_SECRET_NAMES and CI_VARIABLE_NAMES are sorted unique unions', () => {
  assert.deepEqual(CI_SECRET_NAMES, [...new Set(CI_SECRET_NAMES)].toSorted())
  assert.deepEqual(
    CI_VARIABLE_NAMES,
    [...new Set(CI_VARIABLE_NAMES)].toSorted(),
  )
  for (const name of CI_VARIABLE_FALLBACK_NAMES) {
    assert.ok(CI_SECRET_NAMES.includes(name))
    assert.ok(CI_VARIABLE_NAMES.includes(name))
  }
  for (const key of Object.keys(CI_VARIABLE_VALUES)) {
    assert.ok(CI_VARIABLE_NAMES.includes(key))
  }
})
