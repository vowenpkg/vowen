import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PackageUrlUnavailableError,
  parsePackageUrl,
} from '../../../../../../.vowen/scripts/setup/security/lib/package-url.mts'

test('PackageUrlUnavailableError sets name and message', () => {
  const err = new PackageUrlUnavailableError()
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'PackageUrlUnavailableError')
  assert.match(err.message, /PURL parsing is unavailable/u)
})

test('parsePackageUrl fails closed with PackageUrlUnavailableError', () => {
  assert.throws(
    () => parsePackageUrl('pkg:npm/lodash@4.17.21'),
    err => {
      assert.ok(err instanceof PackageUrlUnavailableError)
      assert.equal(err.name, 'PackageUrlUnavailableError')
      return true
    },
  )
})
