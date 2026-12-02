import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isErrnoException,
  isError,
} from '../../../../.vowen/scripts/errors/predicates.mts'

test('isError detects native Error instances', () => {
  assert.equal(isError(new Error('err')), true)
  assert.equal(isError(new TypeError('type')), true)
  assert.equal(isError(new RangeError('range')), true)

  assert.equal(isError(null), false)
  assert.equal(isError(undefined), false)
  assert.equal(isError('error'), false)
  assert.equal(isError({ name: 'Error', message: 'fake' }), false)
})

test('isErrnoException detects native Errors with uppercase code strings', () => {
  assert.equal(isErrnoException(null), false)
  assert.equal(isErrnoException({ code: 'ENOENT' }), false)
  assert.equal(isErrnoException(new Error('no code')), false)
  assert.equal(
    isErrnoException(Object.assign(new Error('numeric'), { code: 42 })),
    false,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('empty'), { code: '' })),
    false,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('lowercase'), { code: 'enoent' })),
    false,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('below A'), { code: '@ERR' })),
    false,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('above Z'), { code: '[ERR' })),
    false,
  )

  assert.equal(
    isErrnoException(Object.assign(new Error('enoent'), { code: 'ENOENT' })),
    true,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('A'), { code: 'A' })),
    true,
  )
  assert.equal(
    isErrnoException(Object.assign(new Error('Z'), { code: 'Z' })),
    true,
  )
})
