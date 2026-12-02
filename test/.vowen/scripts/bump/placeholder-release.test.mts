import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  announcePlaceholderRelease,
  decidePlaceholderRelease,
  FIRST_RELEASE_VERSION,
  isPlaceholderVersion,
} from '../../../../.vowen/scripts/bump/placeholder-release.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

describe('isPlaceholderVersion', () => {
  it('detects 0.0.0, 0.0.0 with build metadata, and prereleases', () => {
    assert.equal(isPlaceholderVersion('0.0.0'), true)
    assert.equal(isPlaceholderVersion('0.0.0+build.1'), true)
    assert.equal(isPlaceholderVersion('0.1.0-prerelease'), true)
    assert.equal(isPlaceholderVersion('1.0.0-rc.1'), true)
  })

  it('returns false for regular shipped semver versions', () => {
    assert.equal(isPlaceholderVersion('0.1.0'), false)
    assert.equal(isPlaceholderVersion('1.0.0'), false)
    assert.equal(isPlaceholderVersion('1.0.0+build.1'), false)
  })
})

describe('decidePlaceholderRelease', () => {
  it('returns non-placeholder when a prior release, changelog section, or non-placeholder version exists', () => {
    const expected = {
      announcement: [],
      placeholder: false,
      version: undefined,
      warning: undefined,
    }
    assert.deepEqual(
      decidePlaceholderRelease({
        changelogVersions: [],
        hasPriorRelease: true,
        manifestVersion: '0.0.0',
      }),
      expected,
    )
    assert.deepEqual(
      decidePlaceholderRelease({
        changelogVersions: ['0.1.0'],
        hasPriorRelease: false,
        manifestVersion: '0.0.0',
      }),
      expected,
    )
    assert.deepEqual(
      decidePlaceholderRelease({
        changelogVersions: undefined,
        hasPriorRelease: false,
        manifestVersion: '0.1.0',
      }),
      expected,
    )
  })

  it('lands FIRST_RELEASE_VERSION for unreleased 0.0.0 when --release-as is omitted', () => {
    const decision = decidePlaceholderRelease({
      hasPriorRelease: false,
      manifestVersion: '0.0.0',
    })
    assert.equal(decision.placeholder, true)
    assert.equal(decision.version, FIRST_RELEASE_VERSION)
    assert.equal(decision.warning, undefined)
    assert.equal(decision.announcement.length, 1)
    assert.match(decision.announcement[0]!, /0\.0\.0/)

    const withBuild = decidePlaceholderRelease({
      changelogVersions: [],
      hasPriorRelease: false,
      manifestVersion: '0.0.0+local',
    })
    assert.equal(withBuild.placeholder, true)
    assert.equal(withBuild.version, FIRST_RELEASE_VERSION)
  })

  it('marks placeholder true with undefined version when --release-as is provided or manifest is prerelease', () => {
    const forced = decidePlaceholderRelease({
      hasPriorRelease: false,
      manifestVersion: '0.0.0',
      releaseAs: 'patch',
    })
    assert.equal(forced.placeholder, true)
    assert.equal(forced.version, undefined)
    assert.equal(forced.announcement.length, 1)

    const prerelease = decidePlaceholderRelease({
      hasPriorRelease: false,
      manifestVersion: '1.0.0-prerelease',
    })
    assert.equal(prerelease.placeholder, true)
    assert.equal(prerelease.version, undefined)
    assert.equal(prerelease.announcement.length, 1)
  })
})

describe('announcePlaceholderRelease', () => {
  it('logs every announcement line and warns only when warning is present', t => {
    const logger = getDefaultLogger()
    const logs: string[] = []
    const warns: string[] = []
    t.mock.method(logger, 'log', (msg: string) => {
      logs.push(msg)
      return logger
    })
    t.mock.method(logger, 'warn', (msg: string) => {
      warns.push(msg)
      return logger
    })

    announcePlaceholderRelease({
      announcement: ['line one', 'line two'],
      placeholder: true,
      version: '0.1.0',
      warning: undefined,
    })
    assert.deepEqual(logs, ['line one', 'line two'])
    assert.deepEqual(warns, [])

    announcePlaceholderRelease({
      announcement: ['line three'],
      placeholder: true,
      version: undefined,
      warning: 'check manifest',
    })
    assert.deepEqual(logs, ['line one', 'line two', 'line three'])
    assert.deepEqual(warns, ['check manifest'])
  })
})
