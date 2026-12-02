import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  renderToneSummary,
  renderToneTui,
} from '../../../../../.vowen/scripts/prose/tone/tui.mts'
import type { ToneReceipt } from '../../../../../.vowen/scripts/prose/tone/types.mts'

function makeReceipt(overrides: Partial<ToneReceipt> = {}): ToneReceipt {
  return {
    cacheOutcome: 'miss',
    catalogVersion: '1.0.0',
    digest: 'abc123',
    labels: {},
    reason: 'classified',
    requestCount: 1,
    settingsVersion: 'v1',
    status: 'advisory',
    surface: 'documentation',
    ...overrides,
  }
}

describe('prose/tone/tui', () => {
  it('renders non-advisory tone summaries with status and reason', () => {
    const skipped = makeReceipt({
      reason: 'surface-disabled',
      requestCount: 0,
      status: 'skipped',
    })
    const unavailable = makeReceipt({
      reason: 'provider-timeout',
      requestCount: 0,
      status: 'unavailable',
    })

    assert.equal(
      renderToneSummary(skipped),
      'Tone analysis: skipped (surface-disabled)',
    )
    assert.equal(
      renderToneSummary(unavailable),
      'Tone analysis: unavailable (provider-timeout)',
    )
  })

  it('renders advisory tone summaries with rounded confidence and labels', () => {
    const receipt = makeReceipt({
      confidence: 0.876,
      labels: { directness: 'direct', warmth: 'neutral' },
    })

    assert.equal(
      renderToneSummary(receipt),
      'Tone analysis: advisory; confidence 88%; directness=direct, warmth=neutral',
    )
  })

  it('defaults advisory confidence to 0% when omitted', () => {
    const receipt = makeReceipt({
      confidence: undefined,
      labels: {},
    })

    assert.equal(
      renderToneSummary(receipt),
      'Tone analysis: advisory; confidence 0%; ',
    )
  })

  it('renders preview TUI without a receipt', () => {
    const output = renderToneTui({
      action: 'preview',
      cancelled: false,
      estimatedCost: 'unknown',
      requestCount: 0,
    })

    assert.equal(
      output,
      [
        'Tone action: preview',
        'Requests: 0',
        'Estimated cost: unknown',
        'Cancelled: no',
        'Action: run again with --send to transmit eligible prose.',
      ].join('\n'),
    )
  })

  it('renders sent TUI with cancelled state and receipt summary', () => {
    const receipt = makeReceipt({
      confidence: 0.92,
      labels: { formality: 'casual' },
    })

    const output = renderToneTui({
      action: 'sent',
      cancelled: true,
      estimatedCost: 'unknown',
      receipt,
      requestCount: 2,
    })

    assert.equal(
      output,
      [
        'Tone action: sent',
        'Requests: 2',
        'Estimated cost: unknown',
        'Cancelled: yes',
        'Tone analysis: advisory; confidence 92%; formality=casual',
        'Action: review the advisory receipt.',
      ].join('\n'),
    )
  })
})
