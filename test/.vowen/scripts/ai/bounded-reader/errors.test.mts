import assert from 'node:assert/strict'
import test from 'node:test'

import { readerError } from '../../../../../.vowen/scripts/ai/bounded-reader/errors.mts'

test('readerError creates an Error with code and formatted message', () => {
  const err = readerError('READER_ARGUMENTS', 'missing model')
  assert.ok(err instanceof Error)
  assert.equal(err.code, 'READER_ARGUMENTS')
  assert.equal(
    err.message,
    'Bounded reader failed. Where: missing model. Fix: check the reader inputs and provider configuration.',
  )
})
