import assert from 'node:assert/strict'
import test from 'node:test'

import { isChangelogPath } from '../../../../.vowen/scripts/release/changelog-path.mts'

test('isChangelogPath matches root and nested changelog variants case-insensitively', () => {
  assert.equal(isChangelogPath('CHANGELOG.md'), true)
  assert.equal(isChangelogPath('changelog.md'), true)
  assert.equal(isChangelogPath('CHANGELOG.markdown'), true)
  assert.equal(isChangelogPath('CHANGELOG'), true)
  assert.equal(isChangelogPath('packages/core/CHANGELOG.md'), true)
  assert.equal(isChangelogPath('packages\\core\\ChangeLog.MD'), true)
})

test('isChangelogPath rejects non-changelog files and extra suffixes', () => {
  assert.equal(isChangelogPath('CHANGELOG.md.bak'), false)
  assert.equal(isChangelogPath('changelog-writer.mts'), false)
  assert.equal(isChangelogPath('CHANGELOG.txt'), false)
  assert.equal(isChangelogPath('README.md'), false)
  assert.equal(isChangelogPath(''), false)
})
