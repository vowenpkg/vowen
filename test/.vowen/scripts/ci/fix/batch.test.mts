import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  CI_FIX_BATCH_MAX_COLLECTION_MS,
  CI_FIX_BATCH_QUIET_MS,
  CI_FIX_BATCH_REFRESH_LIMIT,
  collectCiFixFollowupBatch,
  decideCiFixFollowupRefresh,
  nextCiFixBatchCollectionTime,
  type CiFixFollowupEvent,
} from '../../../../../.vowen/scripts/ci/fix/batch.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const SHA_D = 'd'.repeat(40)

const BASE_LANE = {
  repository: 'owner/repo',
  destination: 'refs/heads/main',
  trustContext: 'trusted',
  repairScope: 'ci-fix',
} as const

describe('ci/fix/batch', () => {
  test('nextCiFixBatchCollectionTime applies quiet and max collection windows', () => {
    assert.equal(
      nextCiFixBatchCollectionTime(1000, 1500),
      1500 + CI_FIX_BATCH_QUIET_MS,
    )
    assert.equal(
      nextCiFixBatchCollectionTime(1000, 5000),
      1000 + CI_FIX_BATCH_MAX_COLLECTION_MS,
    )

    assert.throws(
      () => nextCiFixBatchCollectionTime(Number.NaN, 1000),
      /Event timestamp must be finite/u,
    )
    assert.throws(
      () => nextCiFixBatchCollectionTime(1000, Number.POSITIVE_INFINITY),
      /Event timestamp must be finite/u,
    )
    assert.throws(
      () => nextCiFixBatchCollectionTime(2000, 1000),
      /Last event time must be at or after first event time/u,
    )
  })

  test('collectCiFixFollowupBatch filters, deduplicates, sorts by ancestor order, and summarizes times', () => {
    const events: CiFixFollowupEvent[] = [
      {
        ...BASE_LANE,
        repository: 'other/repo',
        sourceSha: SHA_A,
        observedAtMs: 50,
      },
      {
        ...BASE_LANE,
        destination: 'refs/heads/dev',
        sourceSha: SHA_A,
        observedAtMs: 50,
      },
      {
        ...BASE_LANE,
        trustContext: 'untrusted',
        sourceSha: SHA_A,
        observedAtMs: 50,
      },
      {
        ...BASE_LANE,
        repairScope: 'other',
        sourceSha: SHA_A,
        observedAtMs: 50,
      },
      { ...BASE_LANE, sourceSha: SHA_D, observedAtMs: 50 },
      { ...BASE_LANE, sourceSha: SHA_B, observedAtMs: 300 },
      { ...BASE_LANE, sourceSha: SHA_B, observedAtMs: 200 },
      { ...BASE_LANE, sourceSha: SHA_B, observedAtMs: 250 },
      { ...BASE_LANE, sourceSha: SHA_A, observedAtMs: 400 },
    ]

    const batch = collectCiFixFollowupBatch(events, BASE_LANE, [
      SHA_A,
      SHA_C,
      SHA_B,
    ])
    assert.deepEqual(batch, {
      key: JSON.stringify([
        BASE_LANE.repository,
        BASE_LANE.destination,
        BASE_LANE.trustContext,
        BASE_LANE.repairScope,
      ]),
      ...BASE_LANE,
      sourceShas: [SHA_A, SHA_B],
      firstObservedAtMs: 200,
      lastObservedAtMs: 400,
    })

    const empty = collectCiFixFollowupBatch(
      [{ ...BASE_LANE, sourceSha: SHA_D, observedAtMs: 100 }],
      BASE_LANE,
      [SHA_A],
    )
    assert.equal(empty, undefined)
  })

  test('collectCiFixFollowupBatch validates lane fields, ancestor SHAs, and events', () => {
    for (const field of [
      'repository',
      'destination',
      'trustContext',
      'repairScope',
    ] as const) {
      assert.throws(
        () =>
          collectCiFixFollowupBatch([], { ...BASE_LANE, [field]: '   ' }, [
            SHA_A,
          ]),
        new RegExp(`Invalid ${field}: expected a non-empty string`, 'u'),
      )
      assert.throws(
        () =>
          collectCiFixFollowupBatch(
            [],
            { ...BASE_LANE, [field]: 123 as unknown as string },
            [SHA_A],
          ),
        new RegExp(`Invalid ${field}: expected a non-empty string`, 'u'),
      )
    }

    assert.throws(
      () => collectCiFixFollowupBatch([], BASE_LANE, ['INVALID']),
      /Source SHA must contain 40 lowercase hexadecimal characters/u,
    )
    assert.throws(
      () => collectCiFixFollowupBatch([], BASE_LANE, [SHA_A, SHA_A]),
      new RegExp(`Duplicate ancestor SHA: ${SHA_A}`, 'u'),
    )
    assert.throws(
      () =>
        collectCiFixFollowupBatch(
          [{ ...BASE_LANE, sourceSha: 'bad', observedAtMs: 100 }],
          BASE_LANE,
          [SHA_A],
        ),
      /Source SHA must contain 40 lowercase hexadecimal characters/u,
    )
    assert.throws(
      () =>
        collectCiFixFollowupBatch(
          [{ ...BASE_LANE, sourceSha: SHA_A, observedAtMs: Number.NaN }],
          BASE_LANE,
          [SHA_A],
        ),
      /Event timestamp must be finite/u,
    )
  })

  test('decideCiFixFollowupRefresh checks refresh limit and validates counts', () => {
    assert.deepEqual(decideCiFixFollowupRefresh(0, 2), {
      refresh: true,
      retries: 2,
    })
    assert.deepEqual(
      decideCiFixFollowupRefresh(CI_FIX_BATCH_REFRESH_LIMIT, 0),
      {
        refresh: false,
        retries: 0,
      },
    )

    for (const bad of [-1, 1.5, Number.NaN]) {
      assert.throws(
        () => decideCiFixFollowupRefresh(bad, 0),
        /Refresh count must be a non-negative integer/u,
      )
      assert.throws(
        () => decideCiFixFollowupRefresh(0, bad),
        /Retry count must be a non-negative integer/u,
      )
    }
  })
})
