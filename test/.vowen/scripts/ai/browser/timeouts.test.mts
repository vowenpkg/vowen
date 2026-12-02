import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BEST_EFFORT_CLICK_TIMEOUT_MS,
  REQUIRED_CLICK_TIMEOUT_MS,
} from '../../../../../.vowen/scripts/ai/browser/timeouts.mts'

test('browser timeouts expose expected durations', () => {
  assert.equal(REQUIRED_CLICK_TIMEOUT_MS, 10_000)
  assert.equal(BEST_EFFORT_CLICK_TIMEOUT_MS, 2000)
  assert.ok(BEST_EFFORT_CLICK_TIMEOUT_MS < REQUIRED_CLICK_TIMEOUT_MS)
})
