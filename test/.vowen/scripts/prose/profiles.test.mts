import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AGENT_REPLY_BUDGET_PROMPT,
  AGENT_REPLY_WORD_LIMITS,
  MAX_INLINE_PROSE_WORDS,
  type AgentReplyProfile,
} from '../../../../.vowen/scripts/prose/profiles.mts'

describe('prose profiles', () => {
  it('defines frozen default word limits per reply profile', () => {
    assert.equal(Object.isFrozen(AGENT_REPLY_WORD_LIMITS), true)
    const profiles: readonly AgentReplyProfile[] = [
      'progress',
      'status',
      'final',
    ]
    assert.deepEqual(
      profiles.map(profile => AGENT_REPLY_WORD_LIMITS[profile]),
      [60, 120, 180],
    )
    assert.equal(MAX_INLINE_PROSE_WORDS, 60)
  })

  it('embeds the numeric profile limits in AGENT_REPLY_BUDGET_PROMPT', () => {
    assert.match(AGENT_REPLY_BUDGET_PROMPT, /progress 60 words/)
    assert.match(AGENT_REPLY_BUDGET_PROMPT, /status 120 words/)
    assert.match(AGENT_REPLY_BUDGET_PROMPT, /routine final 180 words/)
    assert.match(
      AGENT_REPLY_BUDGET_PROMPT,
      /Explicit requests for detail override these defaults\./,
    )
  })
})
