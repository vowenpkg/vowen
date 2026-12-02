import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  TONE_REMINDER_CONFIDENCE,
  toneReminder,
} from '../../../../../.vowen/scripts/prose/tone/policy.mts'

describe('prose tone policy', () => {
  it('suppresses reminders below TONE_REMINDER_CONFIDENCE', () => {
    assert.equal(TONE_REMINDER_CONFIDENCE, 0.85)
    assert.equal(
      toneReminder({ tension: 'personally-hostile' }, 0.849),
      undefined,
    )
  })

  it('returns targeted reminders in priority order at or above confidence threshold', () => {
    assert.equal(
      toneReminder(
        {
          clarity: 'ambiguous',
          constructiveness: 'dismissive',
          literalness: 'sarcastic',
          tension: 'personally-hostile',
        },
        0.85,
      ),
      'Review wording that targets a person. State the technical problem and the required action.',
    )

    assert.equal(
      toneReminder(
        {
          clarity: 'ambiguous',
          constructiveness: 'dismissive',
          literalness: 'sarcastic',
          tension: 'measured',
        },
        0.9,
      ),
      'Review dismissive wording. State the evidence and the required action.',
    )

    assert.equal(
      toneReminder(
        {
          clarity: 'ambiguous',
          constructiveness: 'actionable',
          literalness: 'sarcastic',
          tension: 'measured',
        },
        0.9,
      ),
      'Review sarcastic wording. Use literal technical language.',
    )

    assert.equal(
      toneReminder(
        {
          clarity: 'ambiguous',
          constructiveness: 'informational',
          literalness: 'literal',
          tension: 'measured',
        },
        0.9,
      ),
      'Review ambiguous wording. State one concrete action or finding per sentence.',
    )
  })

  it('returns undefined for neutral or positive labels', () => {
    assert.equal(
      toneReminder(
        {
          clarity: 'clear',
          constructiveness: 'actionable',
          literalness: 'literal',
          tension: 'measured',
        },
        0.99,
      ),
      undefined,
    )
  })
})
