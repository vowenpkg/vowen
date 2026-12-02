import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  parseStatuslineSession,
  statuslineTerminal,
} from '../../../../.vowen/scripts/statusline/session.mts'

describe('statusline/session', () => {
  it('parses valid session fields, strips control characters, and falls back to model.id', () => {
    assert.deepEqual(
      parseStatuslineSession({
        context_window: { used_percentage: 42.5 },
        effort: { level: ' \u001Bhigh\u0007 ' },
        model: { display_name: ' Opus 4.5 \u0000', id: 'claude-opus-4-5' },
        rate_limits: {
          five_hour: { resets_at: 1_700_000_000, used_percentage: 12 },
          seven_day: { resets_at: 0, used_percentage: 100 },
        },
      }),
      {
        contextUsedPercent: 42.5,
        effort: 'high',
        fiveHour: { resetsAt: 1_700_000_000, usedPercent: 12 },
        model: 'Opus 4.5',
        sevenDay: { resetsAt: 0, usedPercent: 100 },
      },
    )

    assert.deepEqual(
      parseStatuslineSession({
        model: { display_name: ' \u0000 ', id: 'claude-sonnet' },
        rate_limits: {
          five_hour: { resets_at: -1, used_percentage: 0 },
          seven_day: { used_percentage: 101 },
        },
      }),
      {
        contextUsedPercent: undefined,
        effort: undefined,
        fiveHour: { resetsAt: undefined, usedPercent: 0 },
        model: 'claude-sonnet',
        sevenDay: undefined,
      },
    )
  })

  it('returns undefined fields for invalid payloads and out-of-range metrics', () => {
    for (const invalid of [null, undefined, 'str', 123, []]) {
      assert.deepEqual(parseStatuslineSession(invalid), {
        contextUsedPercent: undefined,
        effort: undefined,
        fiveHour: undefined,
        model: undefined,
        sevenDay: undefined,
      })
    }

    assert.deepEqual(
      parseStatuslineSession({
        context_window: { used_percentage: -0.1 },
        effort: { level: 99 },
        model: { display_name: 123, id: '' },
        rate_limits: {
          five_hour: { used_percentage: Number.NaN },
          seven_day: 'invalid',
        },
      }),
      {
        contextUsedPercent: undefined,
        effort: undefined,
        fiveHour: undefined,
        model: undefined,
        sevenDay: undefined,
      },
    )
  })

  it('derives terminal columns, color, links, and balancer state from env and options', () => {
    assert.deepEqual(
      statuslineTerminal({
        AI_BALANCER_ENABLED: '1',
        AI_BALANCER_PRIMARY_PROVIDER: 'fireworks-ai',
        COLUMNS: '132',
        TERM_PROGRAM: 'iTerm.app',
      }),
      {
        activeProvider: 'fireworks-ai',
        balanced: true,
        color: true,
        columns: 132,
        links: true,
      },
    )

    assert.deepEqual(
      statuslineTerminal(
        {
          AI_BALANCER_ENABLED: '0',
          COLUMNS: '0',
          NO_COLOR: '1',
          TERM_PROGRAM: 'WezTerm',
        },
        { columns: 96 },
      ),
      {
        activeProvider: undefined,
        balanced: false,
        color: false,
        columns: 96,
        links: true,
      },
    )

    assert.deepEqual(
      statuslineTerminal(
        {
          AI_BALANCER_ENABLED: 'other',
          COLUMNS: 'abc',
          TERM: 'dumb',
          TERM_PROGRAM: 'iTerm.app',
        },
        { columns: -10 },
      ),
      {
        activeProvider: undefined,
        balanced: undefined,
        color: false,
        columns: 80,
        links: false,
      },
    )

    assert.equal(statuslineTerminal({ WT_SESSION: 'wt-1' }).links, true)
    assert.equal(
      statuslineTerminal({ TERM_PROGRAM: 'Apple_Terminal' }).links,
      false,
    )
  })
})
