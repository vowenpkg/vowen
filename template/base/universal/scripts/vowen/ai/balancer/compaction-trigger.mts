/**
 * @file When to compact, read off the provider's own rate-limit headers.
 *   THE TIMING INSIGHT. Compaction is itself a model call. It sends the whole
 *   session up and asks for a summary, which is the single largest request a
 *   session ever makes. So the moment you are HARD rate-limited is the moment
 *   you can no longer compact: the one call that would shrink the session is
 *   the one call you cannot afford.
 *   That inverts the obvious policy. Waiting for a 429 and then compacting is
 *   too late. The right moment is the WARNING - quota running low but not yet
 *   gone - because that is the last point where the expensive call still fits.
 *   Compacting then also helps directly: every following request is smaller,
 *   so the remaining quota stretches further.
 *   WHY THIS BEATS FAILING OVER. On a 429 the ladder walks to another
 *   provider, which sends the SAME oversized body somewhere else. If the body
 *   is what exhausted the quota, moving it does not help; it just spends the
 *   next seat's quota at the same rate. Compacting first makes every
 *   subsequent request cheaper on every rung.
 *   The signal is the provider's own headers, not a guess. Anthropic and the
 *   OpenAI-compatible providers both report remaining quota per window; this
 *   reads whichever is present and normalises it.
 */

import { estimateBodyTokens } from './context-budget.mts'

/**
 * Anthropic's marker for a MONTHLY SPEND CAP, not a rate limit.
 *
 * Verified against the vendor's rate-limits documentation. The response is a
 * 429 whose `error.type` is `rate_limit_error`, which makes it look like every
 * other rate limit, but it carries NO `retry-after` and access does not return
 * until 00:00 UTC on the first of the next month. `error.details.error_code`
 * is the only field that tells the two apart.
 *
 * It changes what to do: a rate limit is transient, a spend cap is not, so
 * compacting saves nothing this month and only a different provider helps.
 */
export const SPEND_CAP_ERROR_CODE = 'enforced_spend_limit_reached'

/**
 * The opening of the 400 an operator-set spend limit returns.
 *
 * Distinct shape from the tier cap: HTTP 400 with `invalid_request_error`
 * rather than a 429. Also not transient, and also not helped by compacting.
 */
export const SELF_SET_SPEND_LIMIT_PREFIX =
  'You have reached your specified API usage limits'

/**
 * Whether a response body says the account is out of BUDGET rather than out of
 * rate.
 *
 * Reads the structured marker first, then falls back to the documented message
 * prefix for the 400 form.
 */
export function isSpendLimited(body: unknown): boolean {
  if (typeof body === 'string') {
    return (
      body.includes(SPEND_CAP_ERROR_CODE) ||
      body.includes(SELF_SET_SPEND_LIMIT_PREFIX)
    )
  }
  if (body === null || typeof body !== 'object') {
    return false
  }
  const error = (body as Record<string, unknown>)['error']
  if (error === null || typeof error !== 'object') {
    return false
  }
  const record = error as Record<string, unknown>
  const details = record['details']
  if (details !== null && typeof details === 'object') {
    const code = (details as Record<string, unknown>)['error_code']
    if (code === SPEND_CAP_ERROR_CODE) {
      return true
    }
  }
  const message = record['message']
  return (
    typeof message === 'string' &&
    message.startsWith(SELF_SET_SPEND_LIMIT_PREFIX)
  )
}

/**
 * Header names carrying remaining request or token quota, lowercased.
 *
 * Two vendor spellings, same meaning. Tokens are checked before requests: a
 * large session exhausts a token budget long before it exhausts a request
 * count, so the token headroom is the one that binds.
 */
/**
 * PROVENANCE. The `anthropic-ratelimit-*` names are VERIFIED against the
 * vendor's reference, including that the `tokens-*` pair reports the most
 * restrictive limit in effect, which is why it is read first.
 *
 * The `x-ratelimit-*` names are the OpenAI-compatible convention and are
 * UNVERIFIED for Fireworks and Synthetic. That degrades safely: a provider
 * whose headers do not match reports nothing, so the warning path never fires
 * and the hard-429 path still works. Verify against a live response first.
 */
export const REMAINING_HEADERS: readonly string[] = [
  'anthropic-ratelimit-tokens-remaining',
  'x-ratelimit-remaining-tokens',
  'anthropic-ratelimit-requests-remaining',
  'x-ratelimit-remaining-requests',
]

/**
 * The matching limit headers, in the same order.
 */
export const LIMIT_HEADERS: readonly string[] = [
  'anthropic-ratelimit-tokens-limit',
  'x-ratelimit-limit-tokens',
  'anthropic-ratelimit-requests-limit',
  'x-ratelimit-limit-requests',
]

/**
 * Fraction of quota at or below which a warning fires.
 *
 * A quarter left is enough to pay for one compaction of a large session and
 * still serve the turn that follows it. Lower, and the compaction call itself
 * may not fit; higher, and sessions compact while they still had room to work.
 */
export const RATE_LIMIT_WARNING_RATIO = 0.25

/**
 * How large a request must be before compaction is worth the call.
 *
 * Compaction costs a full round trip. Spending that to shrink a small session
 * loses more than it saves, so a small turn rides out the rate limit instead.
 */
export const COMPACTION_WORTH_IT_TOKENS = 20_000

export interface RateLimitState {
  /**
   * Remaining quota as a fraction of the limit, or undefined when the provider
   * reported neither.
   */
  readonly ratio: number | undefined
  /**
   * Whether the provider reported anything at all.
   */
  readonly reported: boolean
}

function headerNumber(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): number | undefined {
  const raw = headers[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === undefined) {
    return undefined
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Remaining quota as a fraction, read off whichever headers the provider sent.
 *
 * Pairs each remaining header with its matching limit header, so a provider
 * that reports only one of the pair is treated as having reported nothing
 * rather than yielding a ratio against a guessed denominator.
 */
export function readRateLimitState(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): RateLimitState {
  for (let i = 0, { length } = REMAINING_HEADERS; i < length; i += 1) {
    const remaining = headerNumber(headers, REMAINING_HEADERS[i]!)
    const limit = headerNumber(headers, LIMIT_HEADERS[i]!)
    if (remaining === undefined || limit === undefined || limit <= 0) {
      continue
    }
    return { ratio: Math.max(remaining, 0) / limit, reported: true }
  }
  return { ratio: undefined, reported: false }
}

/**
 * Whether the provider is warning that quota is nearly gone.
 */
export function isRateLimitWarning(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  options?: { readonly ratio?: number | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const ratio = opts.ratio ?? RATE_LIMIT_WARNING_RATIO
  const state = readRateLimitState(headers)
  return state.ratio !== undefined && state.ratio <= ratio
}

export interface CompactionDecision {
  /**
   * Whether the client should be asked to compact before the next turn.
   */
  readonly compact: boolean
  /**
   * Why, worded for the operator. Empty when not compacting.
   */
  readonly reason: string
}

/**
 * Decide whether this response should trigger client-side compaction.
 *
 * Fires on a rate-limit WARNING while the session is still large enough for
 * compaction to pay for itself, and on a hard 429 for the same size - the
 * latter is late, but a late compaction still beats failing the same oversized
 * body onto the next provider.
 */
export function decideCompaction(config: {
  readonly body: unknown
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly responseBody?: unknown | undefined
  readonly status: number
}): CompactionDecision {
  const { body, headers, responseBody, status } = {
    __proto__: null,
    ...config,
  } as {
    body: unknown
    headers: Readonly<Record<string, string | string[] | undefined>>
    responseBody?: unknown | undefined
    status: number
  }
  // Out of BUDGET is not out of rate. Compacting shrinks the next request,
  // which is worth nothing when the account cannot spend again until the month
  // turns over. Fail over to a provider that can serve instead.
  if (responseBody !== undefined && isSpendLimited(responseBody)) {
    return { compact: false, reason: '' }
  }
  const tokens = estimateBodyTokens(body)
  if (tokens < COMPACTION_WORTH_IT_TOKENS) {
    return { compact: false, reason: '' }
  }
  if (isRateLimitWarning(headers)) {
    const state = readRateLimitState(headers)
    const percent = Math.round((state.ratio ?? 0) * 100)
    return {
      compact: true,
      reason:
        `the provider reports ${percent}% of its quota left and this turn is about ${tokens} tokens. ` +
        'Compacting now is the last point the call still fits: once the quota is gone, so is the ability to shrink the session.',
    }
  }
  if (status === 429) {
    return {
      compact: true,
      reason:
        `rate limited on a turn of about ${tokens} tokens. ` +
        'Failing this body over sends the same oversized request to the next provider, which spends its quota at the same rate. Compacting makes every following request cheaper on every rung.',
    }
  }
  return { compact: false, reason: '' }
}
