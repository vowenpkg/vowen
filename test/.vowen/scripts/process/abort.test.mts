import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getAbortController,
  getAbortSignal,
} from '../../../../.vowen/scripts/process/abort.mts'

test('getAbortController returns a lazily-created singleton AbortController', () => {
  const first = getAbortController()
  const second = getAbortController()

  assert.ok(first instanceof AbortController)
  assert.equal(second, first)
})

test('getAbortSignal returns the shared controller signal and reflects abort', () => {
  const controller = getAbortController()
  const signal = getAbortSignal()

  assert.ok(signal instanceof AbortSignal)
  assert.equal(signal, controller.signal)
  assert.equal(signal.aborted, false)

  controller.abort('test-cancel')

  assert.equal(signal.aborted, true)
  assert.equal(signal.reason, 'test-cancel')
})
