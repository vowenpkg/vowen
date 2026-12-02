import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEV_SCOPES,
  changelogInternalScope,
  isChangelogDevScope,
} from '../../../../.vowen/scripts/changelog/scopes.mts'

test('changelogInternalScope is Internal', () => {
  assert.equal(changelogInternalScope, 'Internal')
})

test('isChangelogDevScope classifies dev scopes vs consumer scopes and undefined', () => {
  assert.equal(isChangelogDevScope(undefined), false)
  assert.equal(isChangelogDevScope('cli'), false)
  assert.equal(isChangelogDevScope('api'), false)
  assert.equal(isChangelogDevScope(''), false)

  for (const scope of DEV_SCOPES) {
    assert.equal(isChangelogDevScope(scope), true)
  }
})
