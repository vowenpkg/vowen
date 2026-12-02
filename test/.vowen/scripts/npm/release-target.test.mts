import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isNpmCandidateChannelAllowed,
  isValidNpmReleaseTarget,
  npmCandidateChannel,
} from '../../../../.vowen/scripts/npm/release-target.mts'

test('isValidNpmReleaseTarget accepts keywords, semver triples, and candidate versions', () => {
  for (const target of [
    undefined,
    'patch',
    'minor',
    '0.0.1',
    '1.2.3',
    '1.2.3-beta.0',
    '2.0.0-rc.12',
  ]) {
    assert.equal(isValidNpmReleaseTarget(target), true)
  }

  for (const target of [
    '',
    'major',
    '1.2',
    '01.2.3',
    '1.2.3.4',
    '1.2.3-alpha.1',
    '1.2.3-beta.01',
    '1.2.3-beta',
    '1.2.3+build',
  ]) {
    assert.equal(isValidNpmReleaseTarget(target), false)
  }
})

test('npmCandidateChannel extracts beta and rc channels only for valid canonical candidates', () => {
  assert.equal(npmCandidateChannel('1.2.3-beta.0'), 'beta')
  assert.equal(npmCandidateChannel('1.2.3-rc.4'), 'rc')

  for (const version of [
    '1.2.3',
    '1.2.3-alpha.0',
    '01.2.3-beta.0',
    '1.2.3-beta.01',
    `1.${'0'.repeat(250)}.0-beta.0`,
  ]) {
    assert.equal(npmCandidateChannel(version), undefined)
  }
})

test('isNpmCandidateChannelAllowed enforces dist-tag matching for candidate releases', () => {
  assert.equal(isNpmCandidateChannelAllowed('1.2.3', 'latest'), true)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-beta.0', 'beta'), true)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-beta.0', 'next'), true)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-rc.1', 'rc'), true)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-rc.1', 'next'), true)

  assert.equal(isNpmCandidateChannelAllowed('1.2.3-beta.0', 'latest'), false)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-beta.0', 'rc'), false)
  assert.equal(isNpmCandidateChannelAllowed('1.2.3-rc.1', 'beta'), false)
})
