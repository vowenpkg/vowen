import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMPACTION_WORTH_IT_TOKENS,
  decideCompaction,
  isRateLimitWarning,
  isSpendLimited,
  LIMIT_HEADERS,
  RATE_LIMIT_WARNING_RATIO,
  readRateLimitState,
  REMAINING_HEADERS,
  SELF_SET_SPEND_LIMIT_PREFIX,
  SPEND_CAP_ERROR_CODE,
} from '../../../../../.vowen/scripts/ai/balancer/compaction-trigger.mts'

const LARGE_TEXT = 'x'.repeat(COMPACTION_WORTH_IT_TOKENS * 4)
const SMALL_TEXT = 'x'.repeat(100)

test('isSpendLimited detects string, structured, and self-set spend limit bodies', () => {
  assert.equal(
    isSpendLimited(`error: ${SPEND_CAP_ERROR_CODE} on account`),
    true,
  )
  assert.equal(
    isSpendLimited(`${SELF_SET_SPEND_LIMIT_PREFIX} for this month.`),
    true,
  )
  assert.equal(isSpendLimited('regular rate limit exceeded'), false)

  assert.equal(isSpendLimited(null), false)
  assert.equal(isSpendLimited(undefined), false)
  assert.equal(isSpendLimited(429), false)
  assert.equal(isSpendLimited({}), false)
  assert.equal(isSpendLimited({ error: null }), false)
  assert.equal(isSpendLimited({ error: 'string-error' }), false)

  assert.equal(
    isSpendLimited({
      error: {
        details: { error_code: SPEND_CAP_ERROR_CODE },
        message: 'rate limited',
        type: 'rate_limit_error',
      },
    }),
    true,
  )
  assert.equal(
    isSpendLimited({
      error: {
        details: { error_code: 'other_code' },
        message: `${SELF_SET_SPEND_LIMIT_PREFIX} on 2026-12-01`,
        type: 'invalid_request_error',
      },
    }),
    true,
  )
  assert.equal(
    isSpendLimited({
      error: {
        details: null,
        message: 'Transient rate limit',
        type: 'rate_limit_error',
      },
    }),
    false,
  )
  assert.equal(
    isSpendLimited({
      error: {
        message: 400,
      },
    }),
    false,
  )
})

test('readRateLimitState pairs remaining and limit headers in priority order', () => {
  assert.deepEqual(readRateLimitState({}), {
    ratio: undefined,
    reported: false,
  })

  // Unpaired or invalid headers are ignored.
  assert.deepEqual(
    readRateLimitState({
      'anthropic-ratelimit-tokens-remaining': '100',
      'x-ratelimit-limit-tokens': '0',
      'x-ratelimit-remaining-tokens': '50',
      'anthropic-ratelimit-requests-limit': 'not-a-number',
      'anthropic-ratelimit-requests-remaining': '10',
      'x-ratelimit-limit-requests': 'Infinity',
      'x-ratelimit-remaining-requests': '10',
    }),
    {
      ratio: undefined,
      reported: false,
    },
  )

  // Anthropic token headers take precedence over request headers and OpenAI headers.
  assert.deepEqual(
    readRateLimitState({
      'anthropic-ratelimit-requests-limit': '100',
      'anthropic-ratelimit-requests-remaining': '10',
      'anthropic-ratelimit-tokens-limit': '1000',
      'anthropic-ratelimit-tokens-remaining': '200',
      'x-ratelimit-limit-tokens': '1000',
      'x-ratelimit-remaining-tokens': '900',
    }),
    {
      ratio: 0.2,
      reported: true,
    },
  )

  // OpenAI-compatible array header values and negative remaining clamp to 0.
  assert.deepEqual(
    readRateLimitState({
      [REMAINING_HEADERS[1]!]: ['-50', '999'],
      [LIMIT_HEADERS[1]!]: '2000',
    }),
    {
      ratio: 0,
      reported: true,
    },
  )

  // Falls back to requests pair when token headers are absent.
  assert.deepEqual(
    readRateLimitState({
      [REMAINING_HEADERS[3]!]: '3',
      [LIMIT_HEADERS[3]!]: '12',
    }),
    {
      ratio: 0.25,
      reported: true,
    },
  )
})

test('isRateLimitWarning respects default and custom thresholds', () => {
  assert.equal(isRateLimitWarning({}), false)
  assert.equal(
    isRateLimitWarning({
      'anthropic-ratelimit-tokens-limit': '1000',
      'anthropic-ratelimit-tokens-remaining': String(
        1000 * RATE_LIMIT_WARNING_RATIO,
      ),
    }),
    true,
  )
  assert.equal(
    isRateLimitWarning({
      'anthropic-ratelimit-tokens-limit': '1000',
      'anthropic-ratelimit-tokens-remaining': '260',
    }),
    false,
  )
  assert.equal(
    isRateLimitWarning(
      {
        'anthropic-ratelimit-tokens-limit': '1000',
        'anthropic-ratelimit-tokens-remaining': '150',
      },
      { ratio: 0.1 },
    ),
    false,
  )
  assert.equal(
    isRateLimitWarning(
      {
        'anthropic-ratelimit-tokens-limit': '1000',
        'anthropic-ratelimit-tokens-remaining': '150',
      },
      { ratio: undefined },
    ),
    true,
  )
})

test('decideCompaction handles spend limits, small bodies, warnings, 429s, and healthy responses', () => {
  // Monthly spend cap / self-set limit never triggers compaction, even on 429 with large body.
  assert.deepEqual(
    decideCompaction({
      body: { content: LARGE_TEXT },
      headers: {
        'anthropic-ratelimit-tokens-limit': '1000',
        'anthropic-ratelimit-tokens-remaining': '100',
      },
      responseBody: {
        error: {
          details: { error_code: SPEND_CAP_ERROR_CODE },
          type: 'rate_limit_error',
        },
      },
      status: 429,
    }),
    { compact: false, reason: '' },
  )

  // Small body rides out warning and 429 without compacting.
  assert.deepEqual(
    decideCompaction({
      body: { content: SMALL_TEXT },
      headers: {
        'anthropic-ratelimit-tokens-limit': '1000',
        'anthropic-ratelimit-tokens-remaining': '50',
      },
      responseBody: { error: { message: 'normal rate limit' } },
      status: 429,
    }),
    { compact: false, reason: '' },
  )

  // Warning threshold on large body triggers proactive compaction.
  const warnDecision = decideCompaction({
    body: { content: LARGE_TEXT },
    headers: {
      'anthropic-ratelimit-tokens-limit': '1000',
      'anthropic-ratelimit-tokens-remaining': '124',
    },
    status: 200,
  })
  assert.equal(warnDecision.compact, true)
  assert.match(warnDecision.reason, /12% of its quota left/)
  assert.match(warnDecision.reason, /last point the call still fits/)

  // Hard 429 without warning headers on large body still triggers compaction.
  const hard429Decision = decideCompaction({
    body: { content: LARGE_TEXT },
    headers: {},
    status: 429,
  })
  assert.equal(hard429Decision.compact, true)
  assert.match(hard429Decision.reason, /rate limited on a turn of about/)

  // Large body with plenty of quota and non-429 status does not compact.
  assert.deepEqual(
    decideCompaction({
      body: { content: LARGE_TEXT },
      headers: {
        'anthropic-ratelimit-tokens-limit': '1000',
        'anthropic-ratelimit-tokens-remaining': '800',
      },
      status: 200,
    }),
    { compact: false, reason: '' },
  )
})
