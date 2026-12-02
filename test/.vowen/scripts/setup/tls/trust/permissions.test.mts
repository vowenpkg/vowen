import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import { hasPrivateTlsPermissions } from '../../../../../../.vowen/scripts/setup/tls/trust/permissions.mts'

describe('hasPrivateTlsPermissions', () => {
  it('allows any mode on win32', () => {
    assert.equal(hasPrivateTlsPermissions(0o644, 'win32'), true)
    assert.equal(hasPrivateTlsPermissions(0o777, 'win32'), true)
    assert.equal(hasPrivateTlsPermissions(0o000, 'win32'), true)
  })

  it('requires no group or world permission bits on POSIX platforms', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      assert.equal(hasPrivateTlsPermissions(0o600, platform), true)
      assert.equal(hasPrivateTlsPermissions(0o700, platform), true)
      assert.equal(hasPrivateTlsPermissions(0o400, platform), true)
      assert.equal(hasPrivateTlsPermissions(0o10_0600, platform), true)

      assert.equal(hasPrivateTlsPermissions(0o640, platform), false)
      assert.equal(hasPrivateTlsPermissions(0o604, platform), false)
      assert.equal(hasPrivateTlsPermissions(0o644, platform), false)
      assert.equal(hasPrivateTlsPermissions(0o755, platform), false)
      assert.equal(hasPrivateTlsPermissions(0o777, platform), false)
    }
  })

  it('defaults platform to process.platform', () => {
    assert.equal(hasPrivateTlsPermissions(0o600), true)
    assert.equal(hasPrivateTlsPermissions(0o644), process.platform === 'win32')
  })
})
