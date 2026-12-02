import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  parseSpendSnapshot,
  snapshotProviderSpends,
} from '../../../../.vowen/scripts/statusline/snapshot.mts'

describe('statusline/snapshot', () => {
  it('rejects malformed JSON and invalid required snapshot fields', () => {
    const invalidPayloads = [
      '{not-json',
      'null',
      '123',
      JSON.stringify({ measuredAtMs: '1', usd: 0, windowFromMs: 0 }),
      JSON.stringify({ measuredAtMs: 1, usd: -1, windowFromMs: 0 }),
      JSON.stringify({ measuredAtMs: 1, usd: 0, windowFromMs: '0' }),
    ]
    for (const raw of invalidPayloads) {
      assert.equal(parseSpendSnapshot(raw), undefined)
    }
  })

  it('parses minimal snapshots and defaults invalid optional counters to zero', () => {
    const snapshot = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 1000,
        offload: null,
        requests: 'bad',
        unpricedModelCount: 'bad',
        usd: 12.5,
        windowFromMs: 500,
      }),
    )

    assert.deepEqual(snapshot, {
      measuredAtMs: 1000,
      requests: 0,
      unpricedModelCount: 0,
      usd: 12.5,
      windowFromMs: 500,
    })
    assert.deepEqual(snapshotProviderSpends(snapshot!), [])
  })

  it('parses offload provider figures, validates quota gates, and converts to ProviderSpend[]', () => {
    const snapshot = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 2000,
        offload: {
          'fireworks-ai': {
            authoritativeUsd: 3.25,
            messages: 10,
            usd: 3.25,
            windowRequests: 4,
          },
          openai: {
            authoritativeRemaining: 0.75,
            messages: -5,
            quotaSource: 'codex-api',
            rateWindowMinutes: 300,
            usd: 'bad',
            windowRequests: 8,
          },
          synthetic: {
            authoritativeRemaining: 1.5,
            messages: 2,
            quotaSource: 'invalid-source',
            usd: 0,
            windowRequests: 15,
          },
        },
        requests: 30,
        unpricedModelCount: 1,
        usd: 4.5,
        windowFromMs: 1000,
      }),
    )

    assert.deepEqual(snapshot, {
      measuredAtMs: 2000,
      offload: {
        'fireworks-ai': {
          authoritativeRemaining: undefined,
          authoritativeUsd: 3.25,
          messages: 10,
          quotaSource: undefined,
          rateWindowMinutes: undefined,
          usd: 3.25,
          windowRequests: 4,
        },
        openai: {
          authoritativeRemaining: 0.75,
          authoritativeUsd: undefined,
          messages: 0,
          quotaSource: 'codex-api',
          rateWindowMinutes: 300,
          usd: 0,
          windowRequests: 8,
        },
        synthetic: {
          authoritativeRemaining: undefined,
          authoritativeUsd: undefined,
          messages: 2,
          quotaSource: undefined,
          rateWindowMinutes: undefined,
          usd: 0,
          windowRequests: 15,
        },
      },
      requests: 30,
      unpricedModelCount: 1,
      usd: 4.5,
      windowFromMs: 1000,
    })

    assert.deepEqual(snapshotProviderSpends(snapshot!), [
      {
        __proto__: null,
        authoritativeRemaining: undefined,
        authoritativeUsd: 3.25,
        messages: 10,
        model: '',
        provider: 'fireworks-ai',
        quotaSource: undefined,
        rateWindowMinutes: undefined,
        usd: 3.25,
        windowRequests: 4,
      },
      {
        __proto__: null,
        authoritativeRemaining: 0.75,
        authoritativeUsd: undefined,
        messages: 0,
        model: '',
        provider: 'openai',
        quotaSource: 'codex-api',
        rateWindowMinutes: 300,
        usd: 0,
        windowRequests: 8,
      },
      {
        __proto__: null,
        authoritativeRemaining: undefined,
        authoritativeUsd: undefined,
        messages: 2,
        model: '',
        provider: 'synthetic',
        quotaSource: undefined,
        rateWindowMinutes: undefined,
        usd: 0,
        windowRequests: 15,
      },
    ])
  })

  it('skips non-object provider entries and providers lacking quota figures, while allowing authoritativeRemaining gate', () => {
    const snapshot = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 3000,
        offload: {
          'fireworks-ai': 'bad',
          openai: { quotaSource: 'cached-rollout' },
          synthetic: { usd: 5 },
        },
        usd: 0,
        windowFromMs: 0,
      }),
    )

    assert.deepEqual(snapshotProviderSpends(snapshot!), [
      {
        __proto__: null,
        authoritativeRemaining: undefined,
        authoritativeUsd: undefined,
        messages: 0,
        model: '',
        provider: 'openai',
        quotaSource: 'cached-rollout',
        rateWindowMinutes: undefined,
        usd: 0,
        windowRequests: 0,
      },
    ])

    const gatedByRemaining = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 3000,
        offload: {
          'fireworks-ai': { authoritativeRemaining: 0.4 },
          synthetic: { authoritativeRemaining: 0.8 },
        },
        usd: 0,
        windowFromMs: 0,
      }),
    )

    assert.deepEqual(
      snapshotProviderSpends(gatedByRemaining!).map(p => [
        p.provider,
        p.authoritativeRemaining,
      ]),
      [
        ['fireworks-ai', 0.4],
        ['synthetic', 0.8],
      ],
    )

    const fireworksAuthUsdOnly = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 4000,
        offload: {
          'fireworks-ai': { authoritativeUsd: 1.5 },
        },
        usd: 1.5,
        windowFromMs: 0,
      }),
    )
    assert.deepEqual(
      snapshotProviderSpends(fireworksAuthUsdOnly!).map(p => [
        p.provider,
        p.authoritativeUsd,
      ]),
      [['fireworks-ai', 1.5]],
    )

    const fireworksEmpty = parseSpendSnapshot(
      JSON.stringify({
        measuredAtMs: 4000,
        offload: {
          'fireworks-ai': {},
        },
        usd: 0,
        windowFromMs: 0,
      }),
    )
    assert.deepEqual(snapshotProviderSpends(fireworksEmpty!), [])
  })
})
