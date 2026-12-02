import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { OPENCODE_HOME } from '../../../../.vowen/scripts/paths/runtime.mts'
import {
  CODEX_SEAT_MONTHLY_USD,
  DEFAULT_SPEND_PROVIDER,
  FIREWORKS_MONTHLY_USD,
  GAUGE_PROVIDERS,
  LADDER_PROVIDERS,
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_LABELS,
  PROVIDER_META,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
  SYNTHETIC_REQUEST_LIMIT,
  SYNTHETIC_WINDOW_MS,
  normalizeModelName,
  opencodeDbPath,
  quotaKindOf,
  remainingFractionFor,
  shortModelName,
  sumProviderSpend,
  windowMsFor,
} from '../../../../.vowen/scripts/spend/offload.mts'
import type {
  ProviderMeta,
  ProviderSpend,
  SpendWindows,
} from '../../../../.vowen/scripts/spend/offload.mts'

test('provider constants, labels, and ladder ordering are consistent', () => {
  assert.equal(DEFAULT_SPEND_PROVIDER, PROVIDER_FIREWORKS)
  assert.equal(GAUGE_PROVIDERS[0], DEFAULT_SPEND_PROVIDER)
  assert.deepEqual(GAUGE_PROVIDERS, [
    PROVIDER_FIREWORKS,
    PROVIDER_OPENAI,
    PROVIDER_SYNTHETIC,
  ])
  assert.deepEqual(LADDER_PROVIDERS, [
    PROVIDER_FIREWORKS,
    PROVIDER_OPENAI,
    PROVIDER_SYNTHETIC,
    PROVIDER_ODAI,
    PROVIDER_ANTHROPIC,
  ])
  assert.equal(PROVIDER_LABELS[PROVIDER_FIREWORKS], 'fw')
  assert.equal(PROVIDER_LABELS[PROVIDER_OPENAI], 'codex')
  assert.equal(PROVIDER_LABELS[PROVIDER_SYNTHETIC], 'syn')
  assert.equal(PROVIDER_META[PROVIDER_FIREWORKS].quota.kind, 'usd')
  assert.equal(
    (PROVIDER_META[PROVIDER_FIREWORKS].quota as { monthlyUsd: number })
      .monthlyUsd,
    FIREWORKS_MONTHLY_USD,
  )
  assert.equal(PROVIDER_META[PROVIDER_OPENAI].quota.kind, 'seat')
  assert.equal(
    (PROVIDER_META[PROVIDER_OPENAI].quota as { monthlyUsd: number }).monthlyUsd,
    CODEX_SEAT_MONTHLY_USD,
  )
  assert.equal(PROVIDER_META[PROVIDER_SYNTHETIC].quota.kind, 'requests')
  assert.equal(
    (PROVIDER_META[PROVIDER_SYNTHETIC].quota as { limit: number }).limit,
    SYNTHETIC_REQUEST_LIMIT,
  )
})

test('opencodeDbPath uses default OPENCODE_HOME and custom home', () => {
  assert.equal(opencodeDbPath(), path.join(OPENCODE_HOME, 'opencode.db'))
  assert.equal(
    opencodeDbPath('/tmp/custom-opencode'),
    path.join('/tmp/custom-opencode', 'opencode.db'),
  )
})

test('normalizeModelName and shortModelName canonicalize model ids', () => {
  assert.equal(normalizeModelName('GLM-5.2'), 'glm-5.2')
  assert.equal(normalizeModelName('glm-5p2'), 'glm-5.2')
  assert.equal(normalizeModelName('kimi-k2p7-code'), 'kimi-k2.7-code')
  assert.equal(normalizeModelName('fp8'), 'fp8')
  assert.equal(normalizeModelName('gpt-oss-120b'), 'gpt-oss-120b')
  assert.equal(normalizeModelName('deepseek-v4-pro'), 'deepseek-v4-pro')

  assert.equal(
    shortModelName('accounts/fireworks/models/kimi-k2p7-code'),
    'kimi-k2.7-code',
  )
  assert.equal(shortModelName('hf:moonshotai/Kimi-K3'), 'kimi-k3')
  assert.equal(shortModelName('plain-model'), 'plain-model')
  assert.equal(shortModelName(''), '')
})

test('windowMsFor and quotaKindOf inspect provider quota shapes', () => {
  assert.equal(windowMsFor(PROVIDER_SYNTHETIC), SYNTHETIC_WINDOW_MS)
  assert.equal(windowMsFor(PROVIDER_FIREWORKS), SYNTHETIC_WINDOW_MS)
  assert.equal(windowMsFor('unknown-provider'), SYNTHETIC_WINDOW_MS)

  assert.equal(quotaKindOf(PROVIDER_META[PROVIDER_FIREWORKS]), 'usd')
  assert.equal(quotaKindOf(PROVIDER_META[PROVIDER_OPENAI]), 'seat')
  assert.equal(quotaKindOf(PROVIDER_META[PROVIDER_SYNTHETIC]), 'requests')
})

test('sumProviderSpend filters malformed/out-of-window rows and aggregates valid ones', () => {
  const nowMs = 1_700_000_000_000
  const windows: SpendWindows = {
    monthFromMs: nowMs - 30 * 86_400_000,
    nowMs,
  }
  const rows = [
    // Outside month window (too old and future)
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_FIREWORKS,
        cost: 99,
      }),
      time_created: windows.monthFromMs - 1,
    },
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_FIREWORKS,
        cost: 99,
      }),
      time_created: windows.nowMs + 1,
    },
    // Invalid JSON and non-object JSON
    { data: '{bad json', time_created: nowMs - 1000 },
    { data: 'null', time_created: nowMs - 1000 },
    { data: '42', time_created: nowMs - 1000 },
    // Non-assistant role and missing/empty providerID
    {
      data: JSON.stringify({ role: 'user', providerID: PROVIDER_FIREWORKS }),
      time_created: nowMs - 1000,
    },
    {
      data: JSON.stringify({ role: 'assistant', providerID: '' }),
      time_created: nowMs - 1000,
    },
    {
      data: JSON.stringify({ role: 'assistant', providerID: 123 }),
      time_created: nowMs - 1000,
    },
    // Valid fireworks row outside rate window with non-numeric cost and empty modelID
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_FIREWORKS,
        cost: 'not-a-number',
        modelID: '',
      }),
      time_created: nowMs - SYNTHETIC_WINDOW_MS - 1000,
    },
    // Valid fireworks row inside rate window with modelID and numeric cost
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_FIREWORKS,
        cost: 1.25,
        modelID: 'accounts/fireworks/models/glm-5p2',
      }),
      time_created: nowMs - 10_000,
    },
    // Second fireworks row missing modelID preserves prior model
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_FIREWORKS,
        cost: 0.75,
      }),
      time_created: nowMs - 5000,
    },
    // Synthetic row inside window
    {
      data: JSON.stringify({
        role: 'assistant',
        providerID: PROVIDER_SYNTHETIC,
        cost: 0,
        modelID: 'hf:zai/GLM-5.2',
      }),
      time_created: nowMs - 1000,
    },
  ]

  const totals = sumProviderSpend(rows, windows)
  assert.equal(totals.size, 2)

  assert.deepEqual(totals.get(PROVIDER_FIREWORKS), {
    messages: 3,
    model: 'glm-5.2',
    provider: PROVIDER_FIREWORKS,
    usd: 2,
    windowRequests: 2,
  })
  assert.deepEqual(totals.get(PROVIDER_SYNTHETIC), {
    messages: 1,
    model: 'glm-5.2',
    provider: PROVIDER_SYNTHETIC,
    usd: 0,
    windowRequests: 1,
  })
})

test('remainingFractionFor handles authoritative values, seat, usd, requests, and clamping', () => {
  const baseSpend: ProviderSpend = {
    messages: 1,
    model: 'glm-5.2',
    provider: PROVIDER_FIREWORKS,
    usd: 25,
    windowRequests: 100,
  }

  // Default meta with USD provider
  assert.equal(remainingFractionFor(baseSpend), 0.75)

  // Authoritative USD overrides local USD and clamps to [0, 1]
  assert.equal(
    remainingFractionFor({ ...baseSpend, authoritativeUsd: 40 }),
    0.6,
  )
  assert.equal(remainingFractionFor({ ...baseSpend, authoritativeUsd: 200 }), 0)
  assert.equal(remainingFractionFor({ ...baseSpend, authoritativeUsd: -10 }), 1)

  // Zero monthlyUsd with authoritativeUsd falls through to local usd check (returns 1)
  const zeroUsdMeta: ProviderMeta = {
    dashboardUrl: 'https://example.invalid',
    label: 'z',
    payer: 'company',
    quota: { kind: 'usd', monthlyUsd: 0 },
  }
  assert.equal(
    remainingFractionFor({ ...baseSpend, authoritativeUsd: 10 }, zeroUsdMeta),
    1,
  )

  // authoritativeRemaining clamps to [0, 1]
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_OPENAI,
      authoritativeRemaining: 0.42,
    }),
    0.42,
  )
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_OPENAI,
      authoritativeRemaining: 1.5,
    }),
    1,
  )
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_OPENAI,
      authoritativeRemaining: -0.2,
    }),
    0,
  )

  // Seat without authoritativeRemaining: undefined when usd <= 0, fraction when usd > 0
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_OPENAI,
      usd: 0,
    }),
    undefined,
  )
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_OPENAI,
      usd: 50,
    }),
    1 - 50 / CODEX_SEAT_MONTHLY_USD,
  )

  // Requests provider with positive limit and zero limit
  assert.equal(
    remainingFractionFor({
      ...baseSpend,
      provider: PROVIDER_SYNTHETIC,
      windowRequests: 125,
    }),
    1 - 125 / SYNTHETIC_REQUEST_LIMIT,
  )
  const zeroRequestsMeta: ProviderMeta = {
    dashboardUrl: 'https://example.invalid',
    label: 'zr',
    payer: 'personal',
    quota: { kind: 'requests', limit: 0, windowMs: 1000 },
  }
  assert.equal(
    remainingFractionFor(
      { ...baseSpend, provider: PROVIDER_SYNTHETIC },
      zeroRequestsMeta,
    ),
    1,
  )
})
