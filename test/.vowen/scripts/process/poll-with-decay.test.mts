import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  decayIntervalMs,
  errorMessage,
  pollWithDecay,
} from '../../../../.vowen/scripts/process/poll-with-decay.mts'

describe('pollWithDecay', () => {
  it('formats Error and non-Error values', () => {
    assert.equal(errorMessage(new Error('boom')), 'boom')
    assert.equal(errorMessage('plain-error'), 'plain-error')
    assert.equal(errorMessage(42), '42')
  })

  it('computes exponentially decaying intervals bounded by maxMs', () => {
    assert.equal(decayIntervalMs(-2, { initialMs: 100, maxMs: 500 }), 100)
    assert.equal(decayIntervalMs(0, { initialMs: 100, maxMs: 500 }), 100)
    assert.equal(decayIntervalMs(1, { initialMs: 100, maxMs: 500 }), 150)
    assert.equal(
      decayIntervalMs(5, { factor: 2, initialMs: 100, maxMs: 500 }),
      500,
    )
  })

  it('returns immediately when the first probe succeeds', async () => {
    let sleepCalls = 0
    let firstWaitCalls = 0
    const outcome = await pollWithDecay(async () => 'ready', {
      budgetMs: 5000,
      onFirstWait: () => {
        firstWaitCalls += 1
      },
      sleep: async () => {
        sleepCalls += 1
      },
    })
    assert.equal(outcome.timedOut, false)
    assert.equal(outcome.value, 'ready')
    assert.equal(outcome.attempts, 1)
    assert.equal(outcome.lastError, undefined)
    assert.equal(sleepCalls, 0)
    assert.equal(firstWaitCalls, 0)
  })

  it('retries undefined and thrown probes with jitter and onFirstWait once', async () => {
    let time = 1000
    let calls = 0
    let firstWaitCalls = 0
    const sleeps: number[] = []

    const outcome = await pollWithDecay(
      async () => {
        calls += 1
        if (calls === 1) {
          return undefined
        }
        if (calls === 2) {
          throw new Error('transient error')
        }
        return 99
      },
      {
        budgetMs: 5000,
        factor: 2,
        initialMs: 100,
        jitterRatio: 0.5,
        maxMs: 1000,
        now: () => time,
        onFirstWait: () => {
          firstWaitCalls += 1
        },
        random: () => 0.5,
        sleep: async ms => {
          sleeps.push(ms)
          time += ms
        },
      },
    )

    assert.deepEqual(outcome, {
      attempts: 3,
      elapsedMs: 375,
      timedOut: false,
      value: 99,
    })
    assert.equal(firstWaitCalls, 1)
    assert.deepEqual(sleeps, [125, 250])
  })

  it('caps sleep to remaining budget and reports lastError on deadline timeout', async () => {
    let time = 0
    const sleeps: number[] = []

    const outcome = await pollWithDecay(
      async () => {
        throw 'not-yet'
      },
      {
        budgetMs: 250,
        initialMs: 200,
        jitterRatio: 0,
        now: () => time,
        sleep: async ms => {
          sleeps.push(ms)
          time += ms
        },
      },
    )

    assert.deepEqual(outcome, {
      attempts: 3,
      elapsedMs: 250,
      lastError: 'not-yet',
      timedOut: true,
    })
    assert.deepEqual(sleeps, [200, 50])
  })

  it('uses default random jitter and omits onFirstWait when not provided', async () => {
    let calls = 0
    const sleeps: number[] = []
    const outcome = await pollWithDecay(
      async () => {
        calls += 1
        return calls === 2 ? 'ok' : undefined
      },
      {
        budgetMs: 5000,
        initialMs: 100,
        sleep: async ms => {
          sleeps.push(ms)
        },
      },
    )
    assert.equal(outcome.timedOut, false)
    assert.equal(outcome.value, 'ok')
    assert.equal(outcome.attempts, 2)
    assert.equal(sleeps.length, 1)
    assert.ok(sleeps[0]! >= 100 && sleeps[0]! <= 120)
  })

  it('stops at maxAttempts even if sleep does not advance the clock', async () => {
    const sleeps: number[] = []
    const outcome = await pollWithDecay(async () => undefined, {
      budgetMs: 10_000,
      initialMs: 10,
      jitterRatio: 0,
      maxAttempts: 3,
      now: () => 500,
      sleep: async ms => {
        sleeps.push(ms)
      },
    })

    assert.deepEqual(outcome, {
      attempts: 3,
      elapsedMs: 0,
      lastError: undefined,
      timedOut: true,
    })
    assert.equal(sleeps.length, 2)
  })
})
