import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

import { createJudgmentBudget } from '../../../../../.vowen/scripts/ai/typed-judgment/budget.mts'
import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import { closeVowenState } from '../../../../../.vowen/scripts/state/db.mts'
import { initializeVowenStateSchema } from '../../../../../.vowen/scripts/state/schema.mts'

function createMemoryDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  return db
}

function assertJudgmentError(fn: () => unknown, code: string) {
  assert.throws(
    fn,
    error => error instanceof JudgmentError && error.code === code,
  )
}

describe('typed-judgment budget', () => {
  it('validates configuration limits and token/cooldown inputs', () => {
    for (const badOptions of [
      { leaseTtlMs: 0 },
      { maxConcurrent: -1 },
      { maxCooldownMs: 1.5 },
      { minuteRequests: Number.NaN },
      { minuteTokens: Number.POSITIVE_INFINITY },
      { dailyTokens: 0 },
    ]) {
      assertJudgmentError(
        () => createJudgmentBudget(badOptions),
        'invalid_request',
      )
    }

    const db = createMemoryDb()
    const budget = createJudgmentBudget({ database: () => db })
    assertJudgmentError(() => budget.reserve(-1), 'invalid_request')
    assertJudgmentError(() => budget.reserve(Number.NaN), 'invalid_request')
    assertJudgmentError(() => budget.startCooldown(-1), 'invalid_request')
    assertJudgmentError(
      () => budget.startCooldown(Number.POSITIVE_INFINITY),
      'invalid_request',
    )

    const lease = budget.reserve(10)
    assertJudgmentError(() => lease.commit(-5), 'invalid_request')
    lease.release()
    db.close()
  })

  it('tracks concurrent, per-minute, and daily limits across commit, release, expiry, and day rollover', () => {
    const db = createMemoryDb()
    let nowMs = Date.UTC(2026, 10, 28, 12, 0, 0)
    let seq = 0

    const budget = createJudgmentBudget({
      dailyTokens: 150,
      database: () => db,
      leaseId: () => `lease-${++seq}`,
      leaseTtlMs: 1000,
      maxConcurrent: 2,
      minuteRequests: 3,
      minuteTokens: 100,
      now: () => nowMs,
    })

    // Reserve two concurrent leases (fractional token estimate rounds up).
    const lease1 = budget.reserve(24.2)
    assert.equal(Object.getPrototypeOf(lease1), null)
    const lease2 = budget.reserve(25)

    // Third concurrent lease exceeds maxConcurrent=2.
    assertJudgmentError(() => budget.reserve(1), 'budget_exhausted')

    // Commit lease1 with actual tokens; second commit and release are idempotent no-ops.
    lease1.commit(19.1)
    lease1.commit(999)
    lease1.release()

    // Release lease2 deletes its row; subsequent release and commit are no-ops.
    lease2.release()
    lease2.release()
    lease2.commit(999)

    // Now minute usage has 1 committed request (20 tokens). Reserve 2 more requests to hit minuteRequests=3.
    const lease3 = budget.reserve(10)
    const lease4 = budget.reserve(10)
    assertJudgmentError(() => budget.reserve(1), 'budget_exhausted')
    lease3.commit(10)
    lease4.commit(10)

    // Advance past 60s window so minuteRequests resets; day total is 40 tokens.
    nowMs += 61_000
    const lease5 = budget.reserve(60)
    // Exceeds minuteTokens=100 (60 + 41 > 100).
    assertJudgmentError(() => budget.reserve(41), 'budget_exhausted')
    lease5.commit(60)

    // Advance past 60s again; day total is 100, dailyTokens=150, so 51 exceeds dailyTokens.
    nowMs += 61_000
    assertJudgmentError(() => budget.reserve(51), 'budget_exhausted')

    // Active lease expires after leaseTtlMs=1000 and stops blocking maxConcurrent.
    const lease6 = budget.reserve(10)
    const lease7 = budget.reserve(10)
    assertJudgmentError(() => budget.reserve(1), 'budget_exhausted')
    nowMs += 1000
    const lease8 = budget.reserve(10)
    lease8.release()
    lease6.release()
    lease7.release()

    // Advance into the next UTC day: old rows before dayStart are purged, freeing full dailyTokens
    // (100 prior-day tokens + 80 would exceed dailyTokens=150 if not purged).
    nowMs = Date.UTC(2026, 10, 29, 0, 0, 5)
    const nextDayLease = budget.reserve(80)
    nextDayLease.release()
    db.close()
  })

  it('manages provider cooldown clamping, monotonic extension, and expiration', () => {
    const db = createMemoryDb()
    let nowMs = 1_000_000
    const budget = createJudgmentBudget({
      database: () => db,
      maxCooldownMs: 5000,
      now: () => nowMs,
    })

    assert.equal(budget.remainingCooldownMs(), undefined)

    // Clamped to maxCooldownMs=5000.
    assert.equal(budget.startCooldown(20_000), 5000)
    assert.equal(budget.remainingCooldownMs(), 5000)

    // Shorter cooldown does not shrink active until_at.
    nowMs += 1000
    assert.equal(budget.startCooldown(1000), 1000)
    assert.equal(budget.remainingCooldownMs(), 4000)

    // Longer cooldown extends until_at.
    assert.equal(budget.startCooldown(4500.2), 4501)
    assert.equal(budget.remainingCooldownMs(), 4501)

    // Expired cooldown is deleted and returns undefined.
    nowMs += 4501
    assert.equal(budget.remainingCooldownMs(), undefined)
    db.close()
  })

  it('handles non-finite DB row values and default openVowenState in an isolated temp state dir', t => {
    const fakeDb = {
      exec() {},
      prepare() {
        return {
          get() {
            return { until_at: 'not-a-number' }
          },
          run() {},
        }
      },
    } as unknown as DatabaseSync
    const fakeBudget = createJudgmentBudget({
      database: () => fakeDb,
      now: () => 100,
    })
    assert.equal(fakeBudget.remainingCooldownMs(), undefined)

    const tempStateDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-judgment-budget-state-'),
    )
    const prevStateDir = process.env['VOWEN_STATE_DIR']
    process.env['VOWEN_STATE_DIR'] = tempStateDir
    closeVowenState()
    t.after(() => {
      closeVowenState()
      if (prevStateDir === undefined) {
        delete process.env['VOWEN_STATE_DIR']
      } else {
        process.env['VOWEN_STATE_DIR'] = prevStateDir
      }
      rmSync(tempStateDir, { recursive: true, force: true })
    })

    const defaultBudget = createJudgmentBudget()
    const lease = defaultBudget.reserve(10)
    lease.commit(5)
    assert.equal(defaultBudget.remainingCooldownMs(), undefined)
  })
})
