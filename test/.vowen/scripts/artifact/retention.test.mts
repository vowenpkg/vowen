import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getArtifactExpiration,
  isValidArtifactRetentionDays,
} from '../../../../.vowen/scripts/artifact/retention.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

const DAY_MS = 86_400_000

test('isValidArtifactRetentionDays accepts integers 1..400 and rejects everything else', () => {
  assert.equal(isValidArtifactRetentionDays(1), true)
  assert.equal(isValidArtifactRetentionDays(90), true)
  assert.equal(isValidArtifactRetentionDays(400), true)

  assert.equal(isValidArtifactRetentionDays(0), false)
  assert.equal(isValidArtifactRetentionDays(-1), false)
  assert.equal(isValidArtifactRetentionDays(401), false)
  assert.equal(isValidArtifactRetentionDays(1.5), false)
  assert.equal(isValidArtifactRetentionDays(Number.NaN), false)
  assert.equal(isValidArtifactRetentionDays(Number.POSITIVE_INFINITY), false)
  assert.equal(isValidArtifactRetentionDays('30'), false)
  assert.equal(isValidArtifactRetentionDays(null), false)
  assert.equal(isValidArtifactRetentionDays(undefined), false)
  assert.equal(isValidArtifactRetentionDays({}), false)
})

test('getArtifactExpiration returns undefined when retentionDays is omitted or undefined', () => {
  assert.equal(getArtifactExpiration(), undefined)
  assert.equal(getArtifactExpiration({}), undefined)
  assert.equal(getArtifactExpiration({ retentionDays: undefined }), undefined)
})

test('getArtifactExpiration throws RangeError for invalid retentionDays', () => {
  for (const invalid of [0, -5, 401, 7.5, Number.NaN]) {
    assert.throws(
      () => getArtifactExpiration({ retentionDays: invalid }),
      err =>
        err instanceof RangeError &&
        err.message.includes('Invalid artifact retention.'),
    )
  }
})

test('getArtifactExpiration computes ISO expiration and caps to valid GITHUB_RETENTION_DAYS', t => {
  const fixedNow = 1_700_000_000_000
  t.mock.method(Date, 'now', () => fixedNow)

  const uncapped = withEnvSync({ GITHUB_RETENTION_DAYS: undefined }, () =>
    getArtifactExpiration({ retentionDays: 30 }),
  )
  assert.equal(uncapped, new Date(fixedNow + 30 * DAY_MS).toISOString())

  const ignoredInvalidMax = withEnvSync(
    { GITHUB_RETENTION_DAYS: 'not-a-number' },
    () => getArtifactExpiration({ retentionDays: 30 }),
  )
  assert.equal(
    ignoredInvalidMax,
    new Date(fixedNow + 30 * DAY_MS).toISOString(),
  )

  const ignoredOutOfRangeMax = withEnvSync(
    { GITHUB_RETENTION_DAYS: '500' },
    () => getArtifactExpiration({ retentionDays: 30 }),
  )
  assert.equal(
    ignoredOutOfRangeMax,
    new Date(fixedNow + 30 * DAY_MS).toISOString(),
  )

  const cappedToRepoMax = withEnvSync({ GITHUB_RETENTION_DAYS: '14' }, () =>
    getArtifactExpiration({ retentionDays: 90 }),
  )
  assert.equal(cappedToRepoMax, new Date(fixedNow + 14 * DAY_MS).toISOString())

  const belowRepoMax = withEnvSync({ GITHUB_RETENTION_DAYS: '90' }, () =>
    getArtifactExpiration({ retentionDays: 7 }),
  )
  assert.equal(belowRepoMax, new Date(fixedNow + 7 * DAY_MS).toISOString())
})
