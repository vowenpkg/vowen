import assert from 'node:assert/strict'
import test from 'node:test'

import { collectPackumentFailures } from '../../../../.vowen/scripts/lib/taze-output.mts'

test('collectPackumentFailures returns empty array when no failures appear', () => {
  assert.deepEqual(collectPackumentFailures(''), [])
  assert.deepEqual(
    collectPackumentFailures(
      'All packages are up to date.\nAlready up to date\n',
    ),
    [],
  )
})

test('collectPackumentFailures extracts, deduplicates, and sorts failed packages', () => {
  const output = [
    'Failed to fetch package "zod"',
    'Timeout requesting "@scope/alpha"',
    'Failed to fetch package "zod"',
    'Timeout requesting "chalk"',
    'Failed to fetch package "@scope/alpha"',
    'Failed to fetch package "broken\nline"',
    'Already up to date',
  ].join('\n')

  assert.deepEqual(collectPackumentFailures(output), [
    '@scope/alpha',
    'chalk',
    'zod',
  ])
})
