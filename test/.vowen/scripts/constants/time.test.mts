import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DLX_BINARY_CACHE_TTL,
  MILLISECONDS_PER_DAY,
  MILLISECONDS_PER_HOUR,
  MILLISECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
} from '../../../../.vowen/scripts/constants/time.mts'

test('time multipliers and derived DLX cache TTL match expected millisecond values', () => {
  assert.equal(MILLISECONDS_PER_SECOND, 1000)
  assert.equal(MILLISECONDS_PER_MINUTE, 60_000)
  assert.equal(MILLISECONDS_PER_HOUR, 3_600_000)
  assert.equal(MILLISECONDS_PER_DAY, 86_400_000)
  assert.equal(DLX_BINARY_CACHE_TTL, 7 * MILLISECONDS_PER_DAY)
  assert.equal(DLX_BINARY_CACHE_TTL, 604_800_000)
})
