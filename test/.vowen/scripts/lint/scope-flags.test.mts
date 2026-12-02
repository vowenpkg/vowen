import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isScopeFlag,
  RANGE_FLAG_PREFIX,
  resolveExplicitFiles,
  resolveRangeSpecs,
  resolveScopeMode,
  SCOPE_FLAGS,
} from '../../../../.vowen/scripts/lint/scope-flags.mts'

test('SCOPE_FLAGS and isScopeFlag recognize exact scope flags only', () => {
  assert.deepEqual(SCOPE_FLAGS, [
    '--all',
    '--changed',
    '--modified',
    '--staged',
  ])
  for (const flag of SCOPE_FLAGS) {
    assert.equal(isScopeFlag(flag), true)
  }
  assert.equal(isScopeFlag('--range=main..HEAD'), false)
  assert.equal(isScopeFlag('--fix'), false)
  assert.equal(isScopeFlag('src/index.ts'), false)
  assert.equal(isScopeFlag(''), false)
})

test('resolveRangeSpecs preserves order, trims, dedupes, and drops blanks', () => {
  assert.equal(RANGE_FLAG_PREFIX, '--range=')
  assert.deepEqual(resolveRangeSpecs([]), [])
  assert.deepEqual(
    resolveRangeSpecs([
      '--all',
      '--range=',
      '--range=   ',
      '--range=origin/main..HEAD',
      '--staged',
      '--range= v1..v2 ',
      '--range=origin/main..HEAD',
      '--range=v1..v2',
      'src/app.ts',
    ]),
    ['origin/main..HEAD', 'v1..v2'],
  )
})

test('resolveScopeMode applies precedence --all > --staged > modified default', () => {
  assert.equal(resolveScopeMode([]), 'modified')
  assert.equal(resolveScopeMode(['--modified']), 'modified')
  assert.equal(resolveScopeMode(['--changed']), 'modified')
  assert.equal(resolveScopeMode(['--staged']), 'staged')
  assert.equal(resolveScopeMode(['--staged', '--modified']), 'staged')
  assert.equal(resolveScopeMode(['--all']), 'all')
  assert.equal(resolveScopeMode(['--staged', '--all', '--changed']), 'all')
})

test('resolveExplicitFiles returns non-flag positional arguments in order', () => {
  assert.deepEqual(resolveExplicitFiles([]), [])
  assert.deepEqual(
    resolveExplicitFiles([
      '--all',
      '--fix',
      '-q',
      'src/a.ts',
      '--range=a..b',
      'test/a.test.mts',
      '-',
    ]),
    ['src/a.ts', 'test/a.test.mts'],
  )
})
