import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ANY_BACKUP_BRANCH_RE,
  BACKUP_BRANCH_RE,
  STASH_ARCHIVE_REF_PREFIX,
  STASH_ARCHIVE_SHA_LENGTH,
  findBackupBranchesWithUnreleasedCommits,
  formatBackupBranch,
  formatBackupTimestamp,
  formatStashArchiveRef,
  isBackupBranch,
  isCanonicalBackupBranch,
} from '../../../../../.vowen/scripts/backup/branches/naming.mts'

test('exported constants match expected formats and values', () => {
  assert.equal(STASH_ARCHIVE_REF_PREFIX, 'refs/stash-archive/')
  assert.equal(STASH_ARCHIVE_SHA_LENGTH, 12)
  assert.equal(BACKUP_BRANCH_RE.test('backup-20260801-104615'), true)
  assert.equal(ANY_BACKUP_BRANCH_RE.test('backup/slug'), true)
})

test('isCanonicalBackupBranch matches only backup-YYYYMMDD-HHMMSS', () => {
  assert.equal(isCanonicalBackupBranch('backup-20260801-104615'), true)
  assert.equal(isCanonicalBackupBranch('backup-legacy'), false)
  assert.equal(isCanonicalBackupBranch('backup/reorder'), false)
  assert.equal(isCanonicalBackupBranch('backup-2026080-104615'), false)
  assert.equal(isCanonicalBackupBranch('main'), false)
  assert.equal(isCanonicalBackupBranch('prefix-backup-20260801-104615'), false)
})

test('isBackupBranch matches canonical, legacy, and slashed backup refs', () => {
  assert.equal(isBackupBranch('backup-20260801-104615'), true)
  assert.equal(isBackupBranch('backup-legacy'), true)
  assert.equal(isBackupBranch('backup/squash-2026'), true)
  assert.equal(isBackupBranch('main'), false)
  assert.equal(isBackupBranch('feature/backup-1'), false)
  assert.equal(isBackupBranch('backups'), false)
})

test('formatBackupTimestamp formats ISO dates in America/New_York and rejects invalid dates', () => {
  // Winter (EST, UTC-5)
  assert.equal(formatBackupTimestamp('2026-01-15T12:34:56Z'), '20260115-073456')
  // Summer (EDT, UTC-4)
  assert.equal(formatBackupTimestamp('2026-07-15T12:34:56Z'), '20260715-083456')
  assert.throws(
    () => formatBackupTimestamp('not-a-date'),
    /Invalid ISO commit date: not-a-date/,
  )
})

test('formatBackupBranch and formatStashArchiveRef format canonical ref names', () => {
  assert.equal(
    formatBackupBranch('2026-01-15T12:34:56Z'),
    'backup-20260115-073456',
  )
  const sha = 'abcdef1234567890fedcba'
  assert.equal(
    formatStashArchiveRef('2026-01-15T12:34:56Z', sha),
    'refs/stash-archive/20260115-073456-abcdef123456',
  )
})

test('findBackupBranchesWithUnreleasedCommits returns empty when for-each-ref fails', async () => {
  const calls: string[][] = []
  const result = await findBackupBranchesWithUnreleasedCommits(
    'main',
    async args => {
      calls.push(args)
      return { code: 1, stdout: '' }
    },
  )
  assert.deepEqual(result, [])
  assert.deepEqual(calls, [
    ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'],
  ])
})

test('findBackupBranchesWithUnreleasedCommits filters backup branches and collects unreleased commits', async () => {
  const calls: string[][] = []
  const result = await findBackupBranchesWithUnreleasedCommits(
    'origin/main',
    async args => {
      calls.push(args)
      if (args[0] === 'for-each-ref') {
        return {
          code: 0,
          stdout: [
            'main',
            '  backup-20260115-073456  ',
            'backup-empty',
            'backup/failed-log',
            'backup/has-commits',
            '',
          ].join('\r\n'),
        }
      }
      const range = args[2]
      if (range === 'origin/main..backup-20260115-073456') {
        return {
          code: 0,
          stdout: '  abc1234 first commit \r\n\r\n def5678 second commit\n',
        }
      }
      if (range === 'origin/main..backup-empty') {
        return { code: 0, stdout: '   \n\n' }
      }
      if (range === 'origin/main..backup/failed-log') {
        return { code: 128, stdout: '' }
      }
      if (range === 'origin/main..backup/has-commits') {
        return { code: 0, stdout: '1112223 parked work\n' }
      }
      return { code: 1, stdout: '' }
    },
  )

  assert.deepEqual(result, [
    {
      branch: 'backup-20260115-073456',
      commits: ['abc1234 first commit', 'def5678 second commit'],
    },
    {
      branch: 'backup/has-commits',
      commits: ['1112223 parked work'],
    },
  ])
  assert.equal(calls.length, 5)
})
