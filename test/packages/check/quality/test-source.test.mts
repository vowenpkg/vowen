import assert from 'node:assert/strict'
import test from 'node:test'

import { testSource } from '../../../../packages/check/quality/test-source.mts'

test('testSource formats longer timeout literals with numeric separators', () => {
  const source = testSource(
    { id: 'sample', method: 'run', testTimeout: 30_000 },
    './subject.mjs',
    [],
  )
  assert.match(source, /timeout: 30_000/u)
})

test('testSource leaves short timeout literals unchanged', () => {
  const source = testSource(
    { id: 'sample', method: 'run', testTimeout: 9_999 },
    './subject.mjs',
    [],
  )
  assert.match(source, /timeout: 9999/u)
})
