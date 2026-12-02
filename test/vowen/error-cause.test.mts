import assert from 'node:assert/strict'
import test from 'node:test'

import {
  findCauseByReference,
  getErrorCause,
  messageWithCauses,
  stackWithCauses,
} from '../../.vowen/scripts/errors/cause.mts'
import { errorMessage } from '../../.vowen/scripts/errors/message.mts'

test('reads standard Error causes and reports the full message chain', () => {
  const root = new TypeError('root failure')
  const outer = new Error('request failed', { cause: root })

  assert.equal(getErrorCause(outer), root)
  assert.equal(messageWithCauses(outer), 'request failed: root failure')
  assert.equal(errorMessage(outer), 'request failed: root failure')
  assert.match(stackWithCauses(outer), /caused by: /u)
})

test('finds a requested error type through the cause chain', () => {
  const cause = new TypeError('bad input')
  const outer = new Error('operation failed', { cause })

  assert.equal(findCauseByReference(outer, TypeError), cause)
  assert.equal(findCauseByReference(outer, RangeError), undefined)
})

test('handles legacy cause functions, non-errors, and circular chains', () => {
  const cause = new Error('legacy cause')
  const legacy = Object.assign(new Error('outer'), { cause: () => cause })
  assert.equal(getErrorCause(legacy), cause)
  assert.equal(messageWithCauses(legacy), 'outer')
  assert.equal(
    getErrorCause(new Error('primitive cause', { cause: 'offline' })),
    undefined,
  )

  const first = new Error('first')
  const second = new Error('second', { cause: first })
  Object.assign(first, { cause: second })
  assert.equal(messageWithCauses(first), 'first: second: first: ...')
  assert.match(stackWithCauses(first), /causes have become circular\.\.\./u)
})
