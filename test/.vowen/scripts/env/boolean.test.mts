import assert from 'node:assert/strict'
import test from 'node:test'

import { envAsBoolean } from '../../../../.vowen/scripts/env/boolean.mts'

test('envAsBoolean parses truthy and falsy string values with trimming', () => {
  for (const truthy of ['1', 'true', 'TRUE', 'yes', '  Yes  ', '1\n']) {
    assert.equal(envAsBoolean(truthy), true)
  }
  for (const falsy of ['0', 'false', 'FALSE', 'no', 'NO', 'other', 'true!']) {
    assert.equal(envAsBoolean(falsy), false)
  }
})

test('envAsBoolean uses defaultValue for empty or whitespace strings when trimmed', () => {
  assert.equal(envAsBoolean(''), false)
  assert.equal(envAsBoolean('   \t\n '), false)
  assert.equal(envAsBoolean('', { defaultValue: true }), true)
  assert.equal(envAsBoolean('   ', { defaultValue: true }), true)
  assert.equal(envAsBoolean('', { defaultValue: false }), false)
})

test('envAsBoolean respects trim: false option', () => {
  assert.equal(envAsBoolean(' true ', { trim: false }), false)
  assert.equal(envAsBoolean('true', { trim: false }), true)
  assert.equal(envAsBoolean('   ', { defaultValue: true, trim: false }), false)
  assert.equal(envAsBoolean('', { defaultValue: true, trim: false }), true)
})

test('envAsBoolean handles null, undefined, and non-string values', () => {
  assert.equal(envAsBoolean(undefined), false)
  assert.equal(envAsBoolean(null), false)
  assert.equal(envAsBoolean(undefined, { defaultValue: true }), true)
  assert.equal(envAsBoolean(null, { defaultValue: true }), true)
  assert.equal(envAsBoolean(true), true)
  assert.equal(envAsBoolean(false), false)
  assert.equal(envAsBoolean(1), true)
  assert.equal(envAsBoolean(0), false)
  assert.equal(envAsBoolean(Number.NaN), false)
  assert.equal(envAsBoolean({}), true)
})
