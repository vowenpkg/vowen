import assert from 'node:assert/strict'
import test from 'node:test'

import {
  errorMessage,
  errorWithCause,
  findCauseByReference,
  getErrorCause,
  messageWithCauses,
  stackWithCauses,
} from '../../../../.vowen/scripts/errors/message.mts'

test('message.mts re-exports cause helpers', () => {
  assert.equal(typeof errorWithCause, 'function')
  assert.equal(typeof findCauseByReference, 'function')
  assert.equal(typeof getErrorCause, 'function')
  assert.equal(typeof messageWithCauses, 'function')
  assert.equal(typeof stackWithCauses, 'function')
})

test('errorMessage formats Error instances and causes', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom')
  assert.equal(
    errorMessage(new Error('outer', { cause: new Error('inner') })),
    'outer: inner',
  )
  assert.equal(errorMessage(new Error('')), 'Unknown error')
})

test('errorMessage handles null, undefined, primitives, and objects', () => {
  assert.equal(errorMessage(null), 'Unknown error')
  assert.equal(errorMessage(undefined), 'Unknown error')
  assert.equal(errorMessage(''), 'Unknown error')
  assert.equal(errorMessage({}), 'Unknown error')
  assert.equal(errorMessage({ toString: () => '' }), 'Unknown error')
  assert.equal(errorMessage('plain message'), 'plain message')
  assert.equal(errorMessage(404), '404')
  assert.equal(errorMessage(false), 'false')
  assert.equal(errorMessage({ toString: () => 'custom' }), 'custom')
})
