import assert from 'node:assert/strict'
import test from 'node:test'

import { envAsString } from '../../../../.vowen/scripts/env/string.mts'

test('envAsString returns defaultValue when value is null or undefined', () => {
  assert.equal(envAsString(undefined), '')
  assert.equal(envAsString(null), '')
  assert.equal(
    envAsString(undefined, { defaultValue: '  fallback  ' }),
    'fallback',
  )
  assert.equal(
    envAsString(null, { defaultValue: '  fallback  ', trim: false }),
    '  fallback  ',
  )
})

test('envAsString trims strings by default and preserves whitespace when trim is false', () => {
  assert.equal(envAsString('  hello world \n'), 'hello world')
  assert.equal(envAsString('   '), '')
  assert.equal(
    envAsString('  hello world  ', { trim: false }),
    '  hello world  ',
  )
  assert.equal(envAsString('   ', { trim: false }), '   ')
})

test('envAsString coerces non-string values via String', () => {
  assert.equal(envAsString(42), '42')
  assert.equal(envAsString(0), '0')
  assert.equal(envAsString(false), 'false')
  assert.equal(envAsString(true), 'true')
})
