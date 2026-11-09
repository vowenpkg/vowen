import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import {
  clearPath,
  getKeelAppStateDir,
  getKeelDir,
  getKeelHomePath,
  getKeelRepoClonesDir,
  getKeelStateDbPath,
  setPath,
} from './runtime.mts'

const originalEnv = {
  HOME: process.env['HOME'],
  VOWEN_HOME: process.env['VOWEN_HOME'],
  KEEL_HOME: process.env['KEEL_HOME'],
  KEEL_STATE_DIR: process.env['KEEL_STATE_DIR'],
}

after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  for (const key of [
    'socket-user-dir',
    'socket-state-dir',
    'socket-wheelhouse-dir',
  ]) {
    clearPath(key)
  }
})

test('resolves Vowen home, Keel directories, and state overrides', () => {
  process.env['HOME'] = '/users/vowen-test'
  delete process.env['VOWEN_HOME']
  delete process.env['KEEL_HOME']
  delete process.env['KEEL_STATE_DIR']

  assert.equal(getKeelHomePath(), '/users/vowen-test/.vowen')
  assert.equal(getKeelDir(), '/users/vowen-test/.vowen/_keel')
  assert.equal(
    getKeelRepoClonesDir(),
    '/users/vowen-test/.vowen/_keel/repo-clones',
  )

  process.env['KEEL_HOME'] = '/legacy/keel'
  assert.equal(getKeelHomePath(), '/users/vowen-test/.vowen')

  process.env['VOWEN_HOME'] = '/custom/vowen'
  assert.equal(getKeelHomePath(), '/custom/vowen')
  process.env['KEEL_STATE_DIR'] = '/custom/state'
  assert.equal(getKeelAppStateDir('credentials'), '/custom/state/credentials')
  assert.equal(getKeelStateDbPath('keel'), '/custom/state/keel.sqlite')

  setPath('socket-user-dir', '/override/vowen')
  setPath('socket-state-dir', '/override/state')
  setPath('socket-wheelhouse-dir', '/override/keel')
  assert.equal(getKeelHomePath(), '/override/vowen')
  assert.equal(getKeelDir(), '/override/keel')
  assert.equal(getKeelRepoClonesDir(), '/override/keel/repo-clones')
  assert.equal(getKeelAppStateDir('credentials'), '/override/state/credentials')
  assert.equal(getKeelStateDbPath('keel'), '/override/state/keel.sqlite')
})
