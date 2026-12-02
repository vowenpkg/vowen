import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LAUNCH_CONTEXT_TOKENS,
  LAUNCH_MODEL,
  LAUNCH_OUTPUT_TOKENS,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/model.mts'

test('exports conservative launch token budgets and model name', () => {
  assert.equal(LAUNCH_CONTEXT_TOKENS, 65_536)
  assert.equal(LAUNCH_OUTPUT_TOKENS, 8192)
  assert.equal(LAUNCH_MODEL, 'claude-sonnet-5')
})
