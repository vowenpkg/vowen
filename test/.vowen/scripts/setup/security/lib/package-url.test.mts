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

test('parsePackageUrl parses npm and pypi Package URLs via @vowen/purl', () => {
  assert.deepEqual(parsePackageUrl('pkg:npm/lodash@4.17.21'), {
    type: 'npm',
    name: 'lodash',
    version: '4.17.21',
  })
  assert.deepEqual(parsePackageUrl('pkg:npm/%40scope/pkg@1.2.3'), {
    type: 'npm',
    namespace: '@scope',
    name: 'pkg',
    version: '1.2.3',
  })
  assert.deepEqual(parsePackageUrl('pkg:pypi/jactionlint@2.7.1'), {
    type: 'pypi',
    name: 'jactionlint',
    version: '2.7.1',
  })
})
