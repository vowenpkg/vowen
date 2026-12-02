import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import {
  clearReleaseChecksumGithubRateLimits,
  getReleaseChecksumGithubRateLimit,
  readReleaseChecksumGithubRateLimit,
  recordReleaseChecksumGithubRateLimit,
} from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-rate-limit.mts'

describe('github-rate-limit', () => {
  afterEach(() => {
    clearReleaseChecksumGithubRateLimits()
  })

  it('returns undefined when no numeric rate-limit headers are present', () => {
    assert.equal(readReleaseChecksumGithubRateLimit({}), undefined)
    assert.equal(
      readReleaseChecksumGithubRateLimit({
        'x-ratelimit-limit': '',
        'x-ratelimit-remaining': 'not-a-number',
        'x-ratelimit-reset': [],
        'x-ratelimit-used': undefined,
        'x-ratelimit-resource': 'core',
      }),
      undefined,
    )
  })

  it('parses rate-limit headers and defaults resource to core', () => {
    assert.deepEqual(
      readReleaseChecksumGithubRateLimit({
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '4999',
        'x-ratelimit-reset': '1700000000',
        'x-ratelimit-used': '1',
      }),
      {
        limit: 5000,
        remaining: 4999,
        resetEpochSeconds: 1_700_000_000,
        resource: 'core',
        used: 1,
      },
    )

    assert.deepEqual(
      readReleaseChecksumGithubRateLimit({
        'x-ratelimit-remaining': '0',
        'x-ratelimit-resource': '',
      }),
      {
        limit: undefined,
        remaining: 0,
        resetEpochSeconds: undefined,
        resource: 'core',
        used: undefined,
      },
    )
  })

  it('uses the first element for array headers', () => {
    assert.deepEqual(
      readReleaseChecksumGithubRateLimit({
        'x-ratelimit-limit': ['60', '5000'],
        'x-ratelimit-remaining': ['59', '4999'],
        'x-ratelimit-resource': ['graphql', 'core'],
      }),
      {
        limit: 60,
        remaining: 59,
        resetEpochSeconds: undefined,
        resource: 'graphql',
        used: undefined,
      },
    )
  })

  it('records, retrieves, and clears rate-limit snapshots by resource', () => {
    assert.equal(recordReleaseChecksumGithubRateLimit({}), undefined)
    assert.equal(getReleaseChecksumGithubRateLimit(), undefined)

    const coreSnapshot = recordReleaseChecksumGithubRateLimit({
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4990',
      'x-ratelimit-reset': '1700000100',
      'x-ratelimit-used': '10',
    })
    const searchSnapshot = recordReleaseChecksumGithubRateLimit({
      'x-ratelimit-limit': '30',
      'x-ratelimit-remaining': '29',
      'x-ratelimit-resource': 'search',
    })

    assert.deepEqual(getReleaseChecksumGithubRateLimit(), coreSnapshot)
    assert.deepEqual(getReleaseChecksumGithubRateLimit('core'), coreSnapshot)
    assert.deepEqual(
      getReleaseChecksumGithubRateLimit('search'),
      searchSnapshot,
    )
    assert.equal(getReleaseChecksumGithubRateLimit('graphql'), undefined)

    clearReleaseChecksumGithubRateLimits()
    assert.equal(getReleaseChecksumGithubRateLimit('core'), undefined)
    assert.equal(getReleaseChecksumGithubRateLimit('search'), undefined)
  })
})
