import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { pRetry } from '../../../../.vowen/scripts/promises/retry.mts'

describe('pRetry', () => {
  it('returns callback result on first success', async () => {
    let calls = 0
    const result = await pRetry(
      async () => {
        calls += 1
        return 'ok'
      },
      {
        retries: 2,
        baseDelayMs: 1,
        backoffFactor: 2,
        maxDelayMs: 10,
      },
    )

    assert.equal(result, 'ok')
    assert.equal(calls, 1)
  })

  it('returns undefined immediately when signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    let called = false
    const result = await pRetry(
      async () => {
        called = true
        return 'never'
      },
      {
        retries: 2,
        baseDelayMs: 1,
        backoffFactor: 2,
        maxDelayMs: 10,
        signal: controller.signal,
      },
    )

    assert.equal(result, undefined)
    assert.equal(called, false)
  })

  it('retries with exponential backoff clamped to maxDelayMs and jitter', async t => {
    t.mock.method(Math, 'random', () => 0.5)
    const delays: number[] = []
    let attempts = 0

    const result = await pRetry(
      async () => {
        attempts += 1
        if (attempts < 4) {
          throw new Error(`fail-${attempts}`)
        }
        return 'eventual'
      },
      {
        retries: 3,
        baseDelayMs: 2,
        backoffFactor: 2,
        maxDelayMs: 3,
        jitter: true,
        onRetry: (_attempt, _error, delayMs) => {
          delays.push(delayMs)
        },
      },
    )

    assert.equal(result, 'eventual')
    assert.equal(attempts, 4)
    // waitMs: 2 -> min(2,3)=2 + floor(0.5*2)=3; then 4 -> min(4,3)=3 + floor(0.5*3)=4; then 3 -> 4
    assert.deepEqual(delays, [3, 4, 4])
  })

  it('throws lastError when all retries are exhausted', async () => {
    const finalError = new Error('final')
    let attempts = 0

    await assert.rejects(
      pRetry(
        async () => {
          attempts += 1
          if (attempts === 1) {
            throw new Error('first')
          }
          throw finalError
        },
        {
          retries: 1,
          baseDelayMs: 0,
          backoffFactor: 2,
          maxDelayMs: 5,
        },
      ),
      error => error === finalError,
    )

    assert.equal(attempts, 2)
  })

  it('cancels retries when onRetry returns false and onRetryCancelOnFalse is true', async () => {
    const err = new Error('cancel-me')
    let attempts = 0

    await assert.rejects(
      pRetry(
        async () => {
          attempts += 1
          throw err
        },
        {
          retries: 5,
          baseDelayMs: 10,
          backoffFactor: 2,
          maxDelayMs: 100,
          onRetryCancelOnFalse: true,
          onRetry: () => false,
        },
      ),
      error => error === err,
    )

    assert.equal(attempts, 1)
  })

  it('continues retrying when onRetry returns false without onRetryCancelOnFalse', async () => {
    let attempts = 0
    const result = await pRetry(
      async () => {
        attempts += 1
        if (attempts < 2) {
          throw new Error('retry')
        }
        return 'done'
      },
      {
        retries: 2,
        baseDelayMs: 0,
        backoffFactor: 2,
        maxDelayMs: 5,
        onRetry: () => false,
      },
    )

    assert.equal(result, 'done')
    assert.equal(attempts, 2)
  })

  it('clamps numeric override from onRetry to maxDelayMs', async () => {
    let attempts = 0
    const result = await pRetry(
      async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('retry')
        }
        return 'ok'
      },
      {
        retries: 1,
        baseDelayMs: 1,
        backoffFactor: 2,
        maxDelayMs: 2,
        onRetry: () => 5000,
      },
    )

    assert.equal(result, 'ok')
    assert.equal(attempts, 2)
  })

  it('swallows onRetry errors by default and rethrows when onRetryRethrow is true', async () => {
    let attempts = 0
    const swallowed = await pRetry(
      async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('transient')
        }
        return 'ok'
      },
      {
        retries: 1,
        baseDelayMs: 0,
        backoffFactor: 2,
        maxDelayMs: 5,
        onRetry: () => {
          throw new Error('hook-ignored')
        },
      },
    )
    assert.equal(swallowed, 'ok')

    const hookError = new Error('hook-fatal')
    await assert.rejects(
      pRetry(
        async () => {
          throw new Error('transient')
        },
        {
          retries: 1,
          baseDelayMs: 0,
          backoffFactor: 2,
          maxDelayMs: 5,
          onRetryRethrow: true,
          onRetry: () => {
            throw hookError
          },
        },
      ),
      error => error === hookError,
    )
  })

  it('returns undefined when aborted during retry delay', async () => {
    const controller = new AbortController()
    let attempts = 0

    const result = await pRetry(
      async () => {
        attempts += 1
        throw new Error('wait-then-abort')
      },
      {
        retries: 3,
        baseDelayMs: 5000,
        backoffFactor: 2,
        maxDelayMs: 5000,
        signal: controller.signal,
        onRetry: () => {
          queueMicrotask(() => {
            controller.abort()
          })
        },
      },
    )

    assert.equal(result, undefined)
    assert.equal(attempts, 1)
    mock.restoreAll()
  })
})
