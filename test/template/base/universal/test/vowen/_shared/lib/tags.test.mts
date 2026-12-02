import assert from 'node:assert/strict'
import test from 'node:test'

import {
  taggedFlaky,
  taggedUnix,
  taggedWindows,
} from '../../../../../../../../template/base/universal/test/vowen/_shared/lib/tags.mts'

test('taggedFlaky prefixes test titles with [flaky]', () => {
  assert.equal(taggedFlaky('retries on timeout'), '[flaky] retries on timeout')
  assert.equal(taggedFlaky(''), '[flaky] ')
})

test('taggedWindows prefixes test titles with [windows]', () => {
  assert.equal(
    taggedWindows('handles backslashes'),
    '[windows] handles backslashes',
  )
})

test('taggedUnix prefixes test titles with [unix]', () => {
  assert.equal(taggedUnix('checks chmod'), '[unix] checks chmod')
})
