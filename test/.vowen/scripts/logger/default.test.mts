import assert from 'node:assert/strict'
import test from 'node:test'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import { Logger } from '../../../../.vowen/scripts/logger/logger.mts'

test('getDefaultLogger returns a memoized Logger instance', () => {
  const first = getDefaultLogger()
  const second = getDefaultLogger()

  assert.ok(first instanceof Logger)
  assert.equal(second, first)
})
