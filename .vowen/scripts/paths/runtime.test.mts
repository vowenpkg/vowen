import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import {
  clearPath,
  getVowenAppStateDir,
  getVowenDir,
  getVowenHomePath,
  getVowenRepoClonesDir,
  getVowenStateDbPath,
  repoRootFromDirectory,
  setPath,
} from './runtime.mts'

test('resolves a standalone distribution root from its catalog manifest', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-runtime-root-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'catalog'))
  mkdirSync(path.join(root, 'chunks'))
  writeFileSync(path.join(root, 'src/vowen/catalog/manifest.json'), '{}\n')
  assert.equal(repoRootFromDirectory(path.join(root, 'chunks')), root)
})

const originalEnv = {
  HOME: process.env['HOME'],
  VOWEN_HOME: process.env['VOWEN_HOME'],
  VOWEN_STATE_DIR: process.env['VOWEN_STATE_DIR'],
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
    'socket-tool-cache-dir',
  ]) {
    clearPath(key)
  }
})

test('resolves Vowen home, Vowen directories, and state overrides', () => {
  process.env['HOME'] = '/users/vowen-test'
  delete process.env['VOWEN_HOME']
  delete process.env['VOWEN_STATE_DIR']

  assert.equal(getVowenHomePath(), '/users/vowen-test/.vowen')
  assert.equal(getVowenDir(), '/users/vowen-test/.vowen/_vowen')
  assert.equal(
    getVowenRepoClonesDir(),
    '/users/vowen-test/.vowen/_vowen/repo-clones',
  )

  process.env['VOWEN_HOME'] = '/legacy/vowen'
  assert.equal(getVowenHomePath(), '/legacy/vowen')

  process.env['VOWEN_HOME'] = '/custom/vowen'
  assert.equal(getVowenHomePath(), '/custom/vowen')
  process.env['VOWEN_STATE_DIR'] = '/custom/state'
  assert.equal(getVowenAppStateDir('credentials'), '/custom/state/credentials')
  assert.equal(getVowenStateDbPath('vowen'), '/custom/state/vowen.sqlite')

  setPath('socket-user-dir', '/override/vowen')
  setPath('socket-state-dir', '/override/state')
  setPath('socket-tool-cache-dir', '/override/vowen')
  assert.equal(getVowenHomePath(), '/override/vowen')
  assert.equal(getVowenDir(), '/override/vowen')
  assert.equal(getVowenRepoClonesDir(), '/override/vowen/repo-clones')
  assert.equal(
    getVowenAppStateDir('credentials'),
    '/override/state/credentials',
  )
  assert.equal(getVowenStateDbPath('vowen'), '/override/state/vowen.sqlite')
})
