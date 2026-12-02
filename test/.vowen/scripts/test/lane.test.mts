import assert from 'node:assert/strict'
import test from 'node:test'

import { parseTestLane } from '../../../../.vowen/scripts/test/lane.mts'

test('parseTestLane accepts fast, mid, and slow', () => {
  assert.equal(parseTestLane(['fast']), 'fast')
  assert.equal(parseTestLane(['mid']), 'mid')
  assert.equal(parseTestLane(['slow']), 'slow')
})

test('parseTestLane rejects missing, extra, unknown, and flag arguments', () => {
  assert.throws(() => parseTestLane([]), /Gate lane is invalid\./u)
  assert.throws(() => parseTestLane(['fast', 'mid']), /Gate lane is invalid\./u)
  assert.throws(() => parseTestLane(['other']), /Gate lane is invalid\./u)
  assert.throws(() => parseTestLane(['--unknown']), /Unknown option/u)
})
