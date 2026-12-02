import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isWalkable,
  OPAQUE_DIRS,
} from '../../../../.vowen/scripts/lib/opaque-dirs.mts'

test('OPAQUE_DIRS includes expected non-first-party directories', () => {
  for (const name of [
    '.cache',
    '.git',
    '.turbo',
    'build',
    'coverage',
    'deps',
    'dist',
    'external',
    'fixtures',
    'node_modules',
    'submodules',
    'target',
    'third_party',
    'upstream',
    'vendor',
  ]) {
    assert.equal(OPAQUE_DIRS.has(name), true, `expected ${name} in OPAQUE_DIRS`)
  }
})

test('isWalkable rejects opaque directories and dot-directories', () => {
  for (const dir of OPAQUE_DIRS) {
    assert.equal(isWalkable(dir), false)
  }
  assert.equal(isWalkable('.vscode'), false)
  assert.equal(isWalkable('.next'), false)
  assert.equal(isWalkable('.hidden'), false)
})

test('isWalkable accepts normal non-opaque directory names', () => {
  assert.equal(isWalkable('src'), true)
  assert.equal(isWalkable('lib'), true)
  assert.equal(isWalkable('test'), true)
  assert.equal(isWalkable('dist-extra'), true)
  assert.equal(isWalkable('node_modules_backup'), true)
})
