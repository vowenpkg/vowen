import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserTtlCache } from '../../../packages/pasta/src/cache/ttl/browser.mts'
import { createKeyMatcher } from '../../../packages/pasta/src/cache/ttl/shared.mts'
import { parsePowerPercentage } from '../../../packages/pasta/src/power/probe.mts'
import { pFilterChunk } from '../../../packages/pasta/src/promises/iterate.mts'
import {
  firstRetryDelayMs,
  isTransientSpawnFailure,
  nextRetryDelayMs,
  runWithSpawnRetryAsync,
  runWithSpawnRetryUsing,
  shouldRetrySpawn,
  spawnSucceeded,
  totalSpawnAttempts,
} from '../../../packages/pasta/src/process/spawn/retry/policy.mts'
import { createMemoryAdapter } from './unit/ttl-cache/browser-storage.mts'

vi.mock(
  import('../../../packages/pasta/src/primordials/date.mts'),
  async importOriginal => ({
    ...(await importOriginal()),
    DateNow: () => Date.now(),
  }),
)
afterEach(() => vi.useRealTimers())

describe('remaining cache contracts', () => {
  it('uses defaults when option properties explicitly contain undefined', async () => {
    const cache = createBrowserTtlCache({
      memoMaxSize: undefined,
      prefix: undefined,
      ttl: undefined,
    })
    await cache.set('present', 7)
    expect(await cache.get('present')).toBe(7)
    expect([...(await cache.getAll('pres'))]).toEqual([['present', 7]])
    expect(createKeyMatcher('scope', 'alpha')('scope:alphabet')).toBe(true)
    expect(createKeyMatcher('scope', 'alpha')('foreign:alphabet')).toBe(false)
  })

  it('removes expired memo entries during enumeration', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1000)
    const cache = createBrowserTtlCache({ ttl: 10 })
    await cache.set('expired', 1)
    vi.setSystemTime(1011)
    expect([...(await cache.getAll('*'))]).toEqual([])
    expect(await cache.get('expired')).toBeUndefined()
  })

  it('enumerates persistent entries without memoization and drops corrupt entries', async () => {
    const storage = createMemoryAdapter()
    const cache = createBrowserTtlCache({
      memoize: false,
      prefix: 'cold',
      storage,
    })
    await cache.set('valid', 42)
    storage.store.set('cold:corrupt', 'broken json')
    expect([...(await cache.getAll('*'))]).toEqual([['valid', 42]])
    expect(storage.store.has('cold:corrupt')).toBe(false)
    storage.store.delete('cold:valid')
    expect(await cache.get('valid')).toBeUndefined()
  })
})

it('omits values whose asynchronous filter predicate rejects permanently', async () => {
  const failure = new Error('permanent predicate failure')
  expect(
    await pFilterChunk(
      [[1, 2, 3]],
      async value => {
        if (value === 2) {
          throw failure
        }
        return true
      },
      { retries: 0 },
    ),
  ).toEqual([[1, 3]])
})

it.each(['', ' 1', '2.5', '-1', 'NaN', '12%'])(
  'rejects a non-integer power percentage string %j',
  value => {
    expect(parsePowerPercentage(value)).toBeUndefined()
  },
)

describe('retry policy result and ordering contracts', () => {
  it('defaults and clamps delays and attempt counts', () => {
    expect(firstRetryDelayMs()).toBe(1000)
    expect(firstRetryDelayMs({ retryDelayMs: 200, retryMaxDelayMs: 100 })).toBe(
      100,
    )
    expect(nextRetryDelayMs(1000)).toBe(2000)
    expect(
      nextRetryDelayMs(100, { retryFactor: 3, retryMaxDelayMs: 250 }),
    ).toBe(250)
    for (const retries of [undefined, -2, 0, 0.5, NaN, Infinity]) {
      expect(totalSpawnAttempts({ retries })).toBe(1)
    }
    expect(totalSpawnAttempts({ retries: 2.5 })).toBe(3)
  })

  it('distinguishes a launch or signal failure from a completed process', () => {
    expect(
      isTransientSpawnFailure({ error: new Error('missing executable') }),
    ).toBe(true)
    expect(
      isTransientSpawnFailure({ error: null, signal: null, status: 1 }),
    ).toBe(false)
    expect(isTransientSpawnFailure({ signal: 'SIGTERM' })).toBe(true)
    expect(spawnSucceeded({ status: 0 })).toBe(true)
    expect(spawnSucceeded({ status: 0, error: new Error('bad launch') })).toBe(
      false,
    )
    expect(spawnSucceeded({ status: 0, error: null, signal: 'SIGTERM' })).toBe(
      false,
    )
    expect(spawnSucceeded({ status: 1, error: null, signal: null })).toBe(false)
    expect(shouldRetrySpawn({ signal: 'SIGTERM' }, 2, { retries: 1 })).toBe(
      false,
    )
    expect(shouldRetrySpawn({ signal: 'SIGTERM' }, 1, { retries: 1 })).toBe(
      true,
    )
    expect(
      shouldRetrySpawn({ status: 1 }, 1, {
        retries: 1,
        isRetryable: () => false,
      }),
    ).toBe(false)
  })

  it('waits before each synchronous retry and returns the successful result by identity', () => {
    const events: unknown[] = []
    const success = { status: 0 }
    const results = [
      { signal: 'SIGTERM' },
      { error: new Error('retry') },
      success,
    ]
    const actual = runWithSpawnRetryUsing(
      delay => {
        events.push(['wait', delay])
        return true
      },
      () => {
        const result = results.shift()!
        events.push(['attempt', result])
        return result
      },
      { retries: 2, retryDelayMs: 4, retryFactor: 3, retryMaxDelayMs: 10 },
    )
    expect(actual).toBe(success)
    expect(events.map(event => (event as unknown[])[0])).toEqual([
      'attempt',
      'wait',
      'attempt',
      'wait',
      'attempt',
    ])
    expect(events[1]).toEqual(['wait', 4])
    expect(events[3]).toEqual(['wait', 10])
  })

  it.each([
    { result: { status: 1 }, options: undefined },
    { result: { status: 0 }, options: { retries: 3 } },
    { result: { status: 1 }, options: { retries: 3 } },
    { result: { signal: 'SIGTERM' }, options: { retries: 0 } },
  ])(
    'returns terminal synchronous outcomes without a wait %#',
    ({ result, options }) => {
      const sleeper = vi.fn(() => true)
      const attempt = vi.fn(() => result)
      expect(runWithSpawnRetryUsing(sleeper, attempt, options)).toBe(result)
      expect(attempt).toHaveBeenCalledTimes(1)
      expect(sleeper).not.toHaveBeenCalled()
    },
  )

  it('stops synchronous retries when the sleeper cannot wait or the budget ends', () => {
    const failure = { signal: 'SIGTERM' }
    const attempt = vi.fn(() => failure)
    expect(runWithSpawnRetryUsing(() => false, attempt, { retries: 2 })).toBe(
      failure,
    )
    expect(attempt).toHaveBeenCalledTimes(1)
    attempt.mockClear()
    expect(
      runWithSpawnRetryUsing(() => true, attempt, {
        retries: 1,
        retryDelayMs: 0,
      }),
    ).toBe(failure)
    expect(attempt).toHaveBeenCalledTimes(2)
  })

  it('waits before asynchronous retries and returns the successful result', async () => {
    const success = { status: 0 }
    const events: string[] = []
    const results = [{ signal: 'SIGTERM' }, success]
    expect(
      await runWithSpawnRetryAsync(
        async delay => {
          events.push('wait:' + delay)
        },
        async () => {
          events.push('attempt')
          return results.shift()!
        },
        { retries: 1, retryDelayMs: 3 },
      ),
    ).toBe(success)
    expect(events).toEqual(['attempt', 'wait:3', 'attempt'])
  })

  it.each([
    { result: { signal: 'SIGTERM' }, options: undefined, attempts: 1 },
    { result: { status: 1 }, options: { retries: 3 }, attempts: 1 },
    { result: { signal: 'SIGTERM' }, options: { retries: 1 }, attempts: 2 },
  ])(
    'stops asynchronous retries for terminal outcomes %#',
    async ({ result, options, attempts }) => {
      const attempt = vi.fn(async () => result)
      const sleeper = vi.fn(async () => {})
      expect(await runWithSpawnRetryAsync(sleeper, attempt, options)).toBe(
        result,
      )
      expect(attempt).toHaveBeenCalledTimes(attempts)
      expect(sleeper).toHaveBeenCalledTimes(attempts - 1)
    },
  )
})
