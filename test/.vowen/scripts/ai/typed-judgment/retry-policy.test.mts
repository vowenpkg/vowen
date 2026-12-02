import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { JUDGMENT_MAX_COOLDOWN_MS } from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import { parseJudgmentRetryAfter } from '../../../../../.vowen/scripts/ai/typed-judgment/retry-policy.mts'

describe('typed-judgment retry-policy', () => {
  it('returns undefined for null and invalid header values', () => {
    assert.equal(parseJudgmentRetryAfter(null), undefined)
    assert.equal(parseJudgmentRetryAfter('not-a-retry-value'), undefined)
    assert.equal(parseJudgmentRetryAfter('NaN'), undefined)
  })

  it('parses numeric seconds and clamps to the maximum cooldown', () => {
    assert.equal(parseJudgmentRetryAfter('0'), 0)
    assert.equal(parseJudgmentRetryAfter(''), 0)
    assert.equal(parseJudgmentRetryAfter('-5'), 0)
    assert.equal(parseJudgmentRetryAfter('12.5'), 12_500)
    assert.equal(parseJudgmentRetryAfter('999999'), JUDGMENT_MAX_COOLDOWN_MS)
  })

  it('parses HTTP dates relative to now and clamps bounds', () => {
    const now = Date.parse('Wed, 21 Oct 2026 07:27:30 GMT')
    assert.equal(
      parseJudgmentRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT', { now }),
      30_000,
    )
    assert.equal(
      parseJudgmentRetryAfter('Wed, 21 Oct 2026 07:27:00 GMT', { now }),
      0,
    )
    assert.equal(
      parseJudgmentRetryAfter('Wed, 28 Oct 2026 07:28:00 GMT', { now }),
      JUDGMENT_MAX_COOLDOWN_MS,
    )

    const defaultNowResult = parseJudgmentRetryAfter(
      new Date(Date.now() + 5000).toUTCString(),
    )
    assert.ok(
      defaultNowResult !== undefined &&
        defaultNowResult >= 0 &&
        defaultNowResult <= 10_000,
    )
  })
})
