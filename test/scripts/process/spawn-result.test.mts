import assert from 'node:assert/strict'
import test from 'node:test'

import { throwIfSpawnFailed } from '../../../scripts/process/spawn-result.mts'

test('spawn result preserves the operating-system error object', () => {
  const error = Object.assign(new Error('argument list too long'), {
    code: 'E2BIG',
  })
  assert.throws(
    () => throwIfSpawnFailed({ error, status: null }),
    value => {
      assert.equal(value, error)
      assert.equal(value.code, 'E2BIG')
      return true
    },
  )
})

test('spawn result passes successful results through unchanged', () => {
  const result = { error: undefined, status: 0 }
  assert.equal(throwIfSpawnFailed(result), result)
})
