import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SOAK_DAYS,
  SOAK_MINUTES,
} from '../../../../.vowen/scripts/constants/soak.mts'

test('SOAK_DAYS and SOAK_MINUTES represent the 7-day release-age window', () => {
  assert.equal(SOAK_DAYS, 7)
  assert.equal(SOAK_MINUTES, SOAK_DAYS * 24 * 60)
  assert.equal(SOAK_MINUTES, 10_080)
})
