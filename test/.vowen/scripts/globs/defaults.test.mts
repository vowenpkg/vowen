import assert from 'node:assert/strict'
import test from 'node:test'

import { defaultIgnore } from '../../../../.vowen/scripts/globs/defaults.mts'

test('defaultIgnore is frozen and contains expected ignore patterns without duplicates', () => {
  assert.equal(Object.isFrozen(defaultIgnore), true)
  assert.throws(() => {
    ;(defaultIgnore as string[]).push('extra')
  }, TypeError)

  assert.ok(defaultIgnore.length > 0)
  for (const pattern of defaultIgnore) {
    assert.equal(typeof pattern, 'string')
    assert.ok(pattern.length > 0)
  }

  assert.equal(new Set(defaultIgnore).size, defaultIgnore.length)

  for (const expected of [
    '**/.git',
    '**/.npmrc',
    '**/node_modules',
    '**/.DS_Store',
    '**/.gitignore',
    '**/archived-packages/**',
    '**/.env',
    '**/*.tsbuildinfo',
    '**/Thumbs.db',
    '**/bower_components',
  ]) {
    assert.ok(
      defaultIgnore.includes(expected),
      `expected defaultIgnore to include ${expected}`,
    )
  }
})
