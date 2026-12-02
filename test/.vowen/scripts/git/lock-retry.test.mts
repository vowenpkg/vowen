import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_STALE_AFTER_MS,
  isIndexLockFailure,
  isStaleLock,
  nextBackoffMs,
  totalBackoffMs,
} from '../../../../.vowen/scripts/git/lock-retry.mts'

describe('lock-retry', () => {
  it('exposes default constants', () => {
    assert.equal(DEFAULT_BASE_DELAY_MS, 250)
    assert.equal(DEFAULT_MAX_DELAY_MS, 180_000)
    assert.equal(DEFAULT_STALE_AFTER_MS, 120_000)
  })

  it('computes exponential backoff with clamping and non-positive attempt handling', () => {
    assert.equal(nextBackoffMs(-2), 250)
    assert.equal(nextBackoffMs(0), 250)
    assert.equal(nextBackoffMs(1), 500)
    assert.equal(nextBackoffMs(2), 1000)
    assert.equal(nextBackoffMs(10), 180_000)
    assert.equal(nextBackoffMs(2000), 180_000)

    assert.equal(nextBackoffMs(0, { baseDelayMs: 500, maxDelayMs: 300 }), 300)
    assert.equal(nextBackoffMs(2, { baseDelayMs: 100, maxDelayMs: 350 }), 350)
  })

  it('detects index.lock failures from stderr', () => {
    assert.equal(
      isIndexLockFailure(
        "fatal: Unable to create '/repo/.git/index.lock': File exists.",
      ),
      true,
    )
    assert.equal(isIndexLockFailure('fatal: not a git repository'), false)
  })

  it('determines stale locks only when age reaches threshold and no git process runs', () => {
    assert.equal(
      isStaleLock({
        ageMs: DEFAULT_STALE_AFTER_MS,
        gitProcessRunning: false,
      }),
      true,
    )
    assert.equal(
      isStaleLock({
        ageMs: DEFAULT_STALE_AFTER_MS - 1,
        gitProcessRunning: false,
      }),
      false,
    )
    assert.equal(
      isStaleLock({
        ageMs: DEFAULT_STALE_AFTER_MS + 10_000,
        gitProcessRunning: true,
      }),
      false,
    )
    assert.equal(
      isStaleLock({
        ageMs: 5000,
        gitProcessRunning: false,
        staleAfterMs: 5000,
      }),
      true,
    )
  })

  it('sums total backoff across attempts', () => {
    assert.equal(totalBackoffMs(0), 0)
    assert.equal(totalBackoffMs(-1), 0)
    assert.equal(totalBackoffMs(3), 250 + 500 + 1000)
    assert.equal(
      totalBackoffMs(4, { baseDelayMs: 100, maxDelayMs: 250 }),
      100 + 200 + 250 + 250,
    )
  })
})
