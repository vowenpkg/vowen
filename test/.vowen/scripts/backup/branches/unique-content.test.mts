import assert from 'node:assert/strict'
import test from 'node:test'

import {
  hasUniqueContent,
  parseUniqueContentPaths,
  precedesHistoryRoot,
  uniqueContentDiffArgs,
} from '../../../../../.vowen/scripts/backup/branches/unique-content.mts'

test('hasUniqueContent returns true only when onlyOnBackup is non-empty', () => {
  assert.equal(
    hasUniqueContent({ branch: 'backup-20260101-000000', onlyOnBackup: [] }),
    false,
  )
  assert.equal(
    hasUniqueContent({
      branch: 'backup-20260101-000000',
      onlyOnBackup: ['src/lost.mts'],
    }),
    true,
  )
})

test('precedesHistoryRoot compares commit timestamp strictly against root timestamp', () => {
  assert.equal(precedesHistoryRoot(999, 1000), true)
  assert.equal(precedesHistoryRoot(1000, 1000), false)
  assert.equal(precedesHistoryRoot(1001, 1000), false)
})

test('uniqueContentDiffArgs builds NUL-delimited deletion diff argv', () => {
  assert.deepEqual(
    uniqueContentDiffArgs('origin/backup-20260101-000000', 'origin/main'),
    [
      'diff',
      '--diff-filter=D',
      '--name-only',
      '-z',
      'origin/backup-20260101-000000',
      'origin/main',
    ],
  )
})

test('parseUniqueContentPaths splits NUL-delimited output and drops empty entries', () => {
  assert.deepEqual(parseUniqueContentPaths(''), [])
  assert.deepEqual(parseUniqueContentPaths('\0\0'), [])
  assert.deepEqual(
    parseUniqueContentPaths('a.mts\0dir/line\nbreak.mts\0\0z.mts\0'),
    ['a.mts', 'dir/line\nbreak.mts', 'z.mts'],
  )
  assert.deepEqual(parseUniqueContentPaths('single-file.txt'), [
    'single-file.txt',
  ])
})
