import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

import { isErrnoException } from '../../../.vowen/scripts/errors/predicates.mts'

test('errno predicates recognize native and cross-realm system errors', () => {
  assert.equal(
    isErrnoException(Object.assign(new Error(), { code: 'ENOENT' })),
    true,
  )
  assert.equal(
    isErrnoException(
      runInNewContext('Object.assign(new Error(), { code: "EADDRINUSE" })'),
    ),
    true,
  )
})

test('errno predicates reject lookalikes and non-system error codes', () => {
  for (const value of [
    { code: 'ENOENT' },
    { code: 'ENOENT', [Symbol.toStringTag]: 'Error' },
    new Error(),
    Object.assign(new Error(), { code: '' }),
    Object.assign(new Error(), { code: 'custom' }),
    Object.assign(new Error(), { code: 1 }),
    null,
  ]) {
    assert.equal(isErrnoException(value), false)
  }
})
