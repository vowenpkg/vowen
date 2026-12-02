import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GITHUB_APP_CLIENT_ID_NAMES,
  GITHUB_APP_SLUGS,
} from '../../../../.vowen/scripts/github/apps.mts'
import { CI_SECRET_NAMES } from '../../../../.vowen/scripts/github/ci/catalog.mts'

test('GITHUB_APP_CLIENT_ID_NAMES includes only VOWEN_*_CLIENT_ID names from CI_SECRET_NAMES', () => {
  assert.deepEqual(GITHUB_APP_CLIENT_ID_NAMES, [
    'VOWEN_ACTIONS_CLIENT_ID',
    'VOWEN_PR_CLIENT_ID',
    'VOWEN_RELEASE_CLIENT_ID',
  ])
  for (const name of GITHUB_APP_CLIENT_ID_NAMES) {
    assert.ok(CI_SECRET_NAMES.includes(name))
    assert.match(name, /^VOWEN_.+_CLIENT_ID$/)
  }
})

test('GITHUB_APP_SLUGS exposes expected PR and release bot slugs', () => {
  assert.deepEqual(GITHUB_APP_SLUGS, {
    pr: 'socket-pr-bot',
    release: 'socket-release-bot',
  })
})
