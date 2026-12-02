import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CHARS_PER_TOKEN,
  COMPACTION_MARKERS,
  CONTEXT_PRESSURE_RATIO,
  contextFit,
  contextWindowFor,
  estimateBodyTokens,
  IMAGE_TOKEN_CHARGE,
  isCompactionRequest,
  isUnderContextPressure,
  NON_PROMPT_KEYS,
  orderLadderByContext,
  OUTPUT_RESERVE_TOKENS,
  PROVIDER_PRICING_SERVICE,
  stripProviderPrefix,
} from '../../../../../.vowen/scripts/ai/balancer/context-budget.mts'
import type { ContextRankable } from '../../../../../.vowen/scripts/ai/balancer/context-budget.mts'
import type { PricingData } from '../../../../../.vowen/scripts/estimate-ai-cost.mts'

const TEST_PRICING: PricingData = {
  currency: 'USD',
  schemaVersion: 1,
  services: {
    anthropic: {
      displayName: 'Anthropic',
      kind: 'api',
      models: {
        'claude-sonnet-4-5': {
          contextWindow: 200_000,
          inputPerMtok: 3,
          outputPerMtok: 15,
        },
        'claude-1m': {
          contextWindow: 1_000_000,
          inputPerMtok: 3,
          outputPerMtok: 15,
        },
        'tiny-window': {
          contextWindow: 10_000,
          inputPerMtok: 1,
          outputPerMtok: 1,
        },
        'zero-window': {
          contextWindow: 0,
          inputPerMtok: 1,
          outputPerMtok: 1,
        },
        'no-window': {
          inputPerMtok: 1,
          outputPerMtok: 1,
        },
      },
      pricingSource: 'test',
      snapshot: '2026-01-01',
    },
    fireworks: {
      displayName: 'Fireworks',
      kind: 'api',
      models: {
        'accounts/fireworks/models/qwen3-coder-480b': {
          contextWindow: 262_144,
          inputPerMtok: 1,
          outputPerMtok: 1,
        },
      },
      pricingSource: 'test',
      snapshot: '2026-01-01',
    },
  },
  unit: 'per-1M-tokens',
}

test('constants and stripProviderPrefix match documented mappings', () => {
  assert.deepEqual(PROVIDER_PRICING_SERVICE, {
    anthropic: 'anthropic',
    'fireworks-ai': 'fireworks',
    openai: 'openai',
    synthetic: 'synthetic',
  })
  assert.equal(OUTPUT_RESERVE_TOKENS, 32_000)
  assert.equal(CONTEXT_PRESSURE_RATIO, 0.6)
  assert.equal(CHARS_PER_TOKEN, 4)
  assert.equal(IMAGE_TOKEN_CHARGE, 1600)
  assert.ok(NON_PROMPT_KEYS.has('role'))
  assert.ok(NON_PROMPT_KEYS.has('type'))
  assert.equal(COMPACTION_MARKERS.length, 4)

  assert.equal(
    stripProviderPrefix(
      'fireworks-ai/accounts/fireworks/models/qwen3-coder-480b',
    ),
    'accounts/fireworks/models/qwen3-coder-480b',
  )
  assert.equal(
    stripProviderPrefix('anthropic/claude-sonnet-4-5'),
    'claude-sonnet-4-5',
  )
  assert.equal(stripProviderPrefix('odai/local-model'), 'odai/local-model')
  assert.equal(stripProviderPrefix('claude-sonnet-4-5'), 'claude-sonnet-4-5')
})

test('contextWindowFor resolves direct, stripped, default-loaded, and missing windows', () => {
  assert.equal(
    contextWindowFor('claude-sonnet-4-5', { pricing: TEST_PRICING }),
    200_000,
  )
  assert.equal(
    contextWindowFor(
      'fireworks-ai/accounts/fireworks/models/qwen3-coder-480b',
      { pricing: TEST_PRICING },
    ),
    262_144,
  )
  assert.equal(
    contextWindowFor('zero-window', { pricing: TEST_PRICING }),
    undefined,
  )
  assert.equal(
    contextWindowFor('no-window', { pricing: TEST_PRICING }),
    undefined,
  )
  assert.equal(
    contextWindowFor('definitely-unknown-model', { pricing: TEST_PRICING }),
    undefined,
  )
  assert.equal(contextWindowFor('definitely-unknown-model'), undefined)
})

test('estimateBodyTokens counts prompt text, charges images flatly, and skips wire discriminators', () => {
  assert.equal(estimateBodyTokens(null), 0)
  assert.equal(estimateBodyTokens(42), 0)
  assert.equal(estimateBodyTokens(true), 0)

  const body = {
    encoding: 'cl100k_base',
    id: 'msg_1234567890',
    media_type: 'image/png',
    messages: [
      {
        content: [
          { text: '12345678', type: 'text' },
          {
            source: { data: 'A'.repeat(100_000), type: 'base64' },
            type: 'image',
          },
          null,
          123,
        ],
        role: 'assistant',
      },
    ],
    model: 'claude-sonnet-4-5',
    stop_reason: 'end_turn',
    type: 'message',
  }
  assert.equal(estimateBodyTokens(body), 2 + IMAGE_TOKEN_CHARGE)
})

test('isCompactionRequest detects markers case-insensitively and short-circuits', () => {
  assert.equal(isCompactionRequest(null), false)
  assert.equal(isCompactionRequest(123), false)
  assert.equal(
    isCompactionRequest({
      messages: [{ content: 'Just a regular turn', role: 'user' }],
    }),
    false,
  )
  assert.equal(
    isCompactionRequest({
      messages: [
        {
          content: [
            {
              text: 'Please CREATE A DETAILED SUMMARY OF THE CONVERSATION now.',
            },
            { text: 'trailing element after hit to exercise short-circuit' },
          ],
          role: 'user',
        },
        { content: 'second message after hit', role: 'assistant' },
      ],
    }),
    true,
  )
})

test('contextFit and isUnderContextPressure evaluate known, clamped, and unknown windows', () => {
  const unknown = contextFit('unknown-model', 50_000, { pricing: TEST_PRICING })
  assert.deepEqual(unknown, {
    estimatedTokens: 50_000,
    fits: true,
    ratio: undefined,
    window: undefined,
    windowKnown: false,
  })
  assert.equal(isUnderContextPressure(unknown), false)

  const fitting = contextFit('claude-sonnet-4-5', 84_000, {
    pricing: TEST_PRICING,
  })
  assert.equal(fitting.window, 200_000)
  assert.equal(fitting.windowKnown, true)
  assert.equal(fitting.fits, true)
  assert.equal(fitting.ratio, 0.5)
  assert.equal(isUnderContextPressure(fitting), false)
  assert.equal(isUnderContextPressure(fitting, { ratio: 0.4 }), true)

  const pressured = contextFit('claude-sonnet-4-5', 168_000, {
    pricing: TEST_PRICING,
  })
  assert.equal(pressured.fits, true)
  assert.equal(pressured.ratio, 1)
  assert.equal(isUnderContextPressure(pressured), true)

  const clamped = contextFit('tiny-window', 2, { pricing: TEST_PRICING })
  assert.equal(clamped.fits, false)
  assert.equal(clamped.ratio, 2)
  assert.equal(clamped.window, 10_000)

  const defaultLoaded = contextFit('definitely-unknown-model', 100)
  assert.equal(defaultLoaded.windowKnown, false)
})

test('orderLadderByContext preserves cost order at low pressure, sorts roomiest under pressure, and falls back when empty', () => {
  assert.deepEqual(orderLadderByContext([], 1000, TEST_PRICING), [])

  const smallLadder: readonly ContextRankable[] = [
    { model: 'unpriced', wireModel: 'odai/local-model' },
    { model: 'sonnet', wireModel: 'claude-sonnet-4-5' },
    {
      model: 'qwen',
      wireModel: 'fireworks-ai/accounts/fireworks/models/qwen3-coder-480b',
    },
    { model: 'big', wireModel: 'claude-1m' },
  ]

  // Low pressure (10k): unpriced and all fitting rungs keep original cost order.
  const lowPressure = orderLadderByContext(smallLadder, 10_000, TEST_PRICING)
  assert.deepEqual(
    lowPressure.map(r => r.model),
    ['unpriced', 'sonnet', 'qwen', 'big'],
  )

  const ladder: readonly ContextRankable[] = [
    { model: 'tiny', wireModel: 'tiny-window' },
    { model: 'unpriced', wireModel: 'odai/local-model' },
    { model: 'sonnet', wireModel: 'claude-sonnet-4-5' },
    {
      model: 'qwen',
      wireModel: 'fireworks-ai/accounts/fireworks/models/qwen3-coder-480b',
    },
    { model: 'sonnet-copy', wireModel: 'claude-sonnet-4-5' },
    { model: 'big', wireModel: 'claude-1m' },
  ]

  // Under pressure (150k > 0.6 * 168k on sonnet): unpriced and tiny dropped, fitting rungs sorted by window desc, ties broken by index.
  const underPressure = orderLadderByContext(ladder, 150_000, TEST_PRICING)
  assert.deepEqual(
    underPressure.map(r => r.model),
    ['big', 'qwen', 'sonnet', 'sonnet-copy'],
  )

  // Everything dropped -> returns original ladder unchanged.
  const impossible = orderLadderByContext(ladder, 2_000_000, TEST_PRICING)
  assert.strictEqual(impossible, ladder)

  // Default pricing argument works for empty/unknown ladders without throwing.
  const unknownOnly: readonly ContextRankable[] = [
    { model: 'odai', wireModel: 'odai/local-model' },
  ]
  assert.deepEqual(orderLadderByContext(unknownOnly, 100), unknownOnly)
})
