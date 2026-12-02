import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { evaluateTone as clientEvaluateTone } from '../../../../../.vowen/scripts/prose/tone/client.mts'
import { evaluateTone } from '../../../../../.vowen/scripts/prose/tone/evaluate.mts'
import { offToneConfig } from '../../../../../.vowen/scripts/prose/tone/settings.mts'

describe('prose tone client', () => {
  it('re-exports evaluateTone from evaluate.mts', async () => {
    assert.equal(clientEvaluateTone, evaluateTone)
    const outcome = await clientEvaluateTone(
      'Please verify this step.',
      'agent-reply',
      offToneConfig(),
    )
    assert.equal(outcome.receipt.status, 'skipped')
    assert.equal(outcome.receipt.reason, 'not-opted-in')
  })
})
