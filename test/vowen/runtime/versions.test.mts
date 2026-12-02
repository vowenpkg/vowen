import assert from 'node:assert/strict'
import test from 'node:test'

import { compare, gt, sort } from '../../../.vowen/scripts/versions/compare.mts'
import {
  coerceVersion,
  isValidVersion,
  parseVersion,
} from '../../../.vowen/scripts/versions/parse.mts'
import {
  filterVersions,
  maxVersion,
  minVersion,
  satisfiesVersion,
} from '../../../.vowen/scripts/versions/range.mts'

test('version parsing preserves prerelease and build data and rejects invalid input', () => {
  assert.deepEqual(parseVersion('v2.4.6-rc.1+build.9'), {
    major: 2,
    minor: 4,
    patch: 6,
    prerelease: ['rc', 1],
    build: ['build', '9'],
  })
  assert.equal(parseVersion('2.4'), undefined)
  assert.equal(isValidVersion('2.4.6'), true)
  assert.equal(isValidVersion('2.4'), false)
  assert.equal(coerceVersion('v2.4'), '2.4.0')
  assert.equal(coerceVersion('no version'), undefined)
})

test('version comparison follows semver prerelease precedence', () => {
  assert.equal(compare('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)
  assert.equal(compare('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compare('bad', '1.0.0'), undefined)
  assert.equal(gt('1.0.0', '1.0.0-rc.1'), true)
})

test('range helpers use semver range and prerelease rules', () => {
  const versions = ['1.2.0', '1.3.0-beta.1', '1.3.0', '2.0.0']
  assert.deepEqual(filterVersions(versions, '^1.2.0'), ['1.2.0', '1.3.0'])
  assert.equal(satisfiesVersion('1.3.0-beta.1', '^1.2.0'), false)
  assert.deepEqual(filterVersions(versions, '>=1.3.0-beta.1 <2.0.0'), [
    '1.3.0-beta.1',
    '1.3.0',
  ])
  assert.equal(maxVersion(['1.0.0-alpha', '1.0.0-beta']), '1.0.0-beta')
  assert.equal(minVersion(['2.0.0', '1.0.0']), '1.0.0')
  assert.equal(satisfiesVersion('1.0.0', 'not a range'), false)
})

test('version sort helpers leave input arrays unchanged', () => {
  const versions = ['2.0.0', '1.0.0', '1.0.0-alpha']
  assert.deepEqual(sort(versions), ['1.0.0-alpha', '1.0.0', '2.0.0'])
  assert.deepEqual(versions, ['2.0.0', '1.0.0', '1.0.0-alpha'])
})
