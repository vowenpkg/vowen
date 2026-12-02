import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BREW_SOAK_EXCLUDES,
  GO_SOAK_EXCLUDES,
  isSoakExcluded,
  type SoakExclude,
} from '../../../../.vowen/scripts/constants/soak-excludes.mts'

test('GO_SOAK_EXCLUDES and BREW_SOAK_EXCLUDES are arrays of dated entries', () => {
  assert.ok(Array.isArray(GO_SOAK_EXCLUDES))
  assert.ok(Array.isArray(BREW_SOAK_EXCLUDES))
  for (const entry of [...GO_SOAK_EXCLUDES, ...BREW_SOAK_EXCLUDES]) {
    assert.equal(typeof entry.name, 'string')
    assert.equal(typeof entry.reason, 'string')
  }
})

test('isSoakExcluded returns true when name matches an entry and false otherwise', () => {
  const sample: readonly SoakExclude[] = [
    { name: 'github.com/example/mod', reason: '2026-01-01 first-party' },
    { name: 'example-cask', reason: '2026-02-01 unpublishable' },
  ]

  assert.equal(isSoakExcluded([], 'anything'), false)
  assert.equal(isSoakExcluded(sample, 'github.com/example/mod'), true)
  assert.equal(isSoakExcluded(sample, 'example-cask'), true)
  assert.equal(isSoakExcluded(sample, 'github.com/other/mod'), false)
  assert.equal(isSoakExcluded(GO_SOAK_EXCLUDES, 'nonexistent-go-mod'), false)
  assert.equal(isSoakExcluded(BREW_SOAK_EXCLUDES, 'nonexistent-formula'), false)
})
