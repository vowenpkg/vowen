import test from 'node:test'
import assert from 'node:assert/strict'
import { jsFindPackages } from '../../../packages/pasta/src/eco/manifest/find-packages.mts'

test('package queries treat each name independently and preserve caller regex state', () => {
  const first = { name: 'alpha', version: '1.0.0' }
  const second = { name: 'alpha', version: '2.0.0' }
  const lockfile = {
    packages: [first, second, { name: 'xalpha', version: '1.0.0' }],
  }
  const global = /alpha/g
  global.lastIndex = 3
  assert.deepEqual(jsFindPackages(lockfile, global), lockfile.packages)
  assert.deepEqual(jsFindPackages(lockfile, global), lockfile.packages)
  assert.equal(global.lastIndex, 3)
  const sticky = /alpha/y
  sticky.lastIndex = 1
  assert.deepEqual(jsFindPackages(lockfile, sticky), [first, second])
  assert.equal(sticky.lastIndex, 1)
  assert.deepEqual(
    jsFindPackages(lockfile, Object.freeze(/alpha/g)),
    lockfile.packages,
  )
  assert.equal(jsFindPackages(lockfile, /^alpha$/)[0], first)
})
