import assert from 'node:assert/strict'
import test from 'node:test'

import { BURNDOWN_PROMPT_THRESHOLD } from '../../../../.vowen/scripts/constants/burndown.mts'

test('BURNDOWN_PROMPT_THRESHOLD is the canonical 500-violation threshold', () => {
  assert.equal(BURNDOWN_PROMPT_THRESHOLD, 500)
  assert.ok(Number.isInteger(BURNDOWN_PROMPT_THRESHOLD))
  assert.ok(BURNDOWN_PROMPT_THRESHOLD > 0)
})
