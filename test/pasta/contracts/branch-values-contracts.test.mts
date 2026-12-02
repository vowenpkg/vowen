import { expect, it } from 'vitest'
import { envAsString } from '../../../packages/pasta/src/env/string.mts'
import { defaultKeyGen } from '../../../packages/pasta/src/memo/shared.mts'
import {
  shouldSave,
  stringifyWithFormatting,
} from '../../../packages/pasta/src/json/format.mts'
import {
  clearGitHubRateLimitLedger,
  formatDuration,
  formatGitHubRateLimitStatus,
  recordGitHubRateLimit,
} from '../../../packages/pasta/src/github/rate-limit.mts'
import { getGitHubRateLimitWaitMs } from '../../../packages/pasta/src/github/rate-limit-wait.mts'
import { jsParseBunLock } from '../../../packages/pasta/src/eco/npm/bun/lockfile/parse.mts'
import { TokenBucketLimiter } from '../../../packages/pasta/src/native-messaging/rate-limit.mts'

it('keeps consumed newest and oldest origins hot when evicting the least recently used bucket', () => {
  const limiter = new TokenBucketLimiter({
    capacity: 2,
    refillIntervalMs: 1000,
    maxKeys: 2,
  })
  expect(limiter.consume('first', 0)).toBe(true)
  expect(limiter.consume('first', 0)).toBe(true)
  expect(limiter.consume('second', 0)).toBe(true)
  expect(limiter.consume('first', 0)).toBe(false)
  expect(limiter.consume('third', 0)).toBe(true)
  expect(limiter.peek('first')).toBe(0)
  expect(limiter.peek('second')).toBeUndefined()
  expect(limiter.size()).toBe(2)
})

it('preserves requested whitespace on string and nonstring environment values', () => {
  expect(envAsString('  caller  ', { trim: false })).toBe('  caller  ')
  expect(envAsString(42)).toBe('42')
  expect(envAsString({ toString: () => '  caller  ' })).toBe('caller')
  expect(envAsString({ toString: () => '  caller  ' }, { trim: false })).toBe(
    '  caller  ',
  )
})

it('keeps function names in memo keys and provides a stable tag for truly nameless functions', () => {
  function namedFixture() {}
  const anonymous = [function () {}][0]
  expect(anonymous.name).toBe('')
  expect(JSON.parse(defaultKeyGen([namedFixture, anonymous]))).toEqual([
    '\0fn:namedFixture',
    '\0fn:anonymous',
  ])
})

it('uses supplied JSON sorting and defaults explicit null formatting without mutating caller values', () => {
  const content = { a: 1, z: 2 }
  const seen: unknown[] = []
  const sortFn = value => {
    seen.push(value)
    return { z: value.z, a: value.a }
  }
  expect(
    shouldSave(content, content, '{\n  "a": 1,\n  "z": 2\n}\n', { sortFn }),
  ).toBe(true)
  expect(seen).toEqual([{ a: 1, z: 2 }])
  expect(
    shouldSave(content, content, '{\n  "z": 2,\n  "a": 1\n}\n', { sortFn }),
  ).toBe(false)
  expect(content).toEqual({ a: 1, z: 2 })
  expect(
    stringifyWithFormatting({ a: 1 }, { indent: null, newline: null }),
  ).toBe('{\n  "a": 1\n}\n')
})

it('formats incomplete quota telemetry without inventing absent limits and omits zero second suffixes', () => {
  expect(formatDuration(60)).toBe('1m')
  expect(formatDuration(3600)).toBe('1h')
  expect(
    formatGitHubRateLimitStatus({
      snapshot: { resource: 'fixture', remaining: 2 },
      now: 0,
    }),
  ).toBe('GitHub rate limit (fixture): 2 remaining')
  expect(
    formatGitHubRateLimitStatus({ snapshot: { resource: 'fixture' }, now: 0 }),
  ).toBe('GitHub rate limit (fixture): no budget reported')
})

it('plans quota resets from the requested resource ledger and leaves missing resources unwaited', () => {
  clearGitHubRateLimitLedger()
  try {
    recordGitHubRateLimit({
      'x-ratelimit-resource': 'fixture',
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '2',
    })
    expect(
      getGitHubRateLimitWaitMs({
        resource: 'fixture',
        now: 0,
        maxWaitMs: 3000,
      }),
    ).toBe(2000)
    expect(
      getGitHubRateLimitWaitMs({ resource: 'missing', now: 0 }),
    ).toBeUndefined()
    expect(getGitHubRateLimitWaitMs({ now: 0 })).toBeUndefined()
  } finally {
    clearGitHubRateLimitLedger()
  }
})

it('ignores malformed Bun tuples while indexing all three versions of one package', () => {
  const parsed = jsParseBunLock(
    JSON.stringify({
      lockfileVersion: 1,
      packages: {
        invalid: null,
        wrong: [42],
        nameless: [''],
        first: ['alpha@1.0.0'],
        second: ['alpha@2.0.0'],
        third: ['alpha@3.0.0'],
      },
    }),
  )
  expect(parsed.packages.map(({ name, version }) => [name, version])).toEqual([
    ['alpha', '1.0.0'],
    ['alpha', '2.0.0'],
    ['alpha', '3.0.0'],
  ])
  expect(parsed._index.alpha).toEqual([0, 1, 2])
  expect(Object.isFrozen(parsed.packages)).toBe(true)
})
