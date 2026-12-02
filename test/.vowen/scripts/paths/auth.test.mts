import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import {
  credentialBindingLockPath,
  credentialKeychainAttentionPath,
  credentialKeychainPromptIpcDirectory,
  credentialKeychainPromptVowenPath,
  credentialMigrationDirectory,
  credentialMigrationPath,
  credentialOnePasswordSourcePath,
  credentialOtpBindingsPath,
  credentialProfileDirectory,
  credentialProfileLockPath,
  credentialProfilePath,
} from '../../../../.vowen/scripts/paths/auth.mts'
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const VALID_HEX_64 = 'a'.repeat(64)

test('resolves credential profile, migration, lock, and source paths', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-auth-'))
  t.after(() => {
    clearPath('socket-state-dir')
    rmSync(tmpDir, { recursive: true, force: true })
  })

  setPath('socket-state-dir', tmpDir)
  const expectedDir = normalizePath(path.join(tmpDir, 'credentials'))

  assert.equal(credentialProfileDirectory(), expectedDir)
  assert.equal(credentialProfilePath(), path.join(expectedDir, 'profile.json'))
  assert.equal(
    credentialProfileLockPath(),
    `${path.join(expectedDir, 'profile.json')}.lock`,
  )
  assert.equal(
    credentialProfileLockPath({ profilePath: '/tmp/custom-profile.json' }),
    '/tmp/custom-profile.json.lock',
  )
  assert.equal(
    credentialMigrationDirectory(),
    path.join(expectedDir, 'migrations'),
  )
  assert.equal(
    credentialMigrationPath(VALID_HEX_64),
    path.join(expectedDir, 'migrations', `${VALID_HEX_64}.json`),
  )
  assert.equal(
    credentialBindingLockPath(VALID_HEX_64),
    path.join(expectedDir, 'locks', `${VALID_HEX_64}.json`),
  )
  assert.equal(
    credentialKeychainAttentionPath(),
    path.join(expectedDir, 'keychain-attention.json'),
  )
  assert.equal(
    credentialOtpBindingsPath(),
    path.join(expectedDir, 'otp-bindings.json'),
  )
  assert.equal(
    credentialOnePasswordSourcePath(VALID_HEX_64),
    path.join(expectedDir, 'one-password', `${VALID_HEX_64}.json`),
  )
})

test('rejects invalid 64-char hex IDs in auth path helpers', () => {
  assert.throws(
    () => credentialMigrationPath('not-valid'),
    /Credential migration operation ID is invalid/,
  )
  assert.throws(
    () => credentialMigrationPath('A'.repeat(64)),
    /Credential migration operation ID is invalid/,
  )
  assert.throws(
    () => credentialBindingLockPath('1234'),
    /Credential binding ID is invalid/,
  )
  assert.throws(
    () => credentialOnePasswordSourcePath('xyz'),
    /Credential source binding is invalid/,
  )
})

test('resolves keychain prompt IPC paths with getuid and pid fallback', t => {
  const uidSuffix = process.getuid?.() ?? process.pid
  assert.equal(
    credentialKeychainPromptIpcDirectory(),
    path.join(os.tmpdir(), `socket-keychain-prompt-${uidSuffix}`),
  )
  assert.equal(
    credentialKeychainPromptVowenPath(),
    path.join(
      os.tmpdir(),
      `socket-keychain-prompt-${uidSuffix}`,
      'coordinator.sock',
    ),
  )

  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'getuid')
  t.after(() => {
    if (originalDescriptor) {
      Object.defineProperty(process, 'getuid', originalDescriptor)
    }
  })
  Object.defineProperty(process, 'getuid', {
    configurable: true,
    writable: true,
    value: undefined,
  })
  assert.equal(
    credentialKeychainPromptIpcDirectory(),
    path.join(os.tmpdir(), `socket-keychain-prompt-${process.pid}`),
  )
})
