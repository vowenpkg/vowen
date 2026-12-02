import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { mergeBunLcovReports } from '../../../../.vowen/scripts/cover/bun-lcov.mts'

const REPO_ROOT = path.resolve('/tmp/vowen-bun-lcov-repo')
const absFile = (rel: string): string =>
  path.resolve(REPO_ROOT, rel).replace(/\\/g, '/')

test('mergeBunLcovReports returns empty string for empty or recordless reports', () => {
  assert.equal(mergeBunLcovReports([], REPO_ROOT), '')
  assert.equal(
    mergeBunLcovReports(['', '   \nTN:suite\nend_of_record\n'], REPO_ROOT),
    '',
  )
})

test('mergeBunLcovReports merges lines, functions, ordering, CRLF, and missing end_of_record', () => {
  const reportA = [
    'TN:lane-a',
    'SF:src/z.ts',
    'FN:10,20,zeta',
    'FN:2,alpha',
    'FNDA:0,alpha',
    'FNDA:3,zeta',
    'DA:10,2',
    'DA:2,0',
    'LF:2',
    'LH:1',
    'BRDA:2,0,0,1',
    'end_of_record',
    'SF:./src/a.ts',
    'FN:1,first',
    'DA:1,4',
    'LF:1',
    'LH:1',
  ].join('\r\n')

  const reportB = [
    'SF:src\\z.ts',
    'FN:2,alpha',
    'FN:10,20,zeta',
    'FNDA:2,alpha',
    'FNDA:1,zeta',
    'DA:2,5',
    'DA:12,0',
    'LF:2',
    'LH:1',
    'end_of_record',
  ].join('\n')

  const merged = mergeBunLcovReports([reportA, reportB], REPO_ROOT)
  assert.equal(
    merged,
    [
      `SF:${absFile('src/a.ts')}`,
      'FN:1,first',
      'FNDA:0,first',
      'DA:1,4',
      'FNF:1',
      'FNH:0',
      'LF:1',
      'LH:1',
      'end_of_record',
      `SF:${absFile('src/z.ts')}`,
      'FN:10,20,zeta',
      'FN:2,alpha',
      'FNDA:4,zeta',
      'FNDA:2,alpha',
      'DA:2,5',
      'DA:10,2',
      'DA:12,0',
      'FNF:2',
      'FNH:2',
      'LF:3',
      'LH:2',
      'end_of_record',
      '',
    ].join('\n'),
  )
})

test('mergeBunLcovReports merges summary-only function coverage using max covered', () => {
  const reportA = [
    'SF:src/summary.ts',
    'DA:1,1',
    'FNF:3',
    'FNH:1',
    'LF:1',
    'LH:1',
    'end_of_record',
  ].join('\n')
  const reportB = [
    'SF:src/summary.ts',
    'DA:1,2',
    'FNF:3',
    'FNH:2',
    'LF:1',
    'LH:1',
    'end_of_record',
  ].join('\n')

  const merged = mergeBunLcovReports([reportA, reportB], REPO_ROOT)
  assert.equal(
    merged,
    [
      `SF:${absFile('src/summary.ts')}`,
      'DA:1,3',
      'FNF:3',
      'FNH:2',
      'LF:1',
      'LH:1',
      'end_of_record',
      '',
    ].join('\n'),
  )
})

test('mergeBunLcovReports rejects invalid counters and overflow sums', () => {
  assert.throws(
    () =>
      mergeBunLcovReports(['SF:src/a.ts\nDA:abc,1\nend_of_record'], REPO_ROOT),
    /Invalid Bun coverage counter/,
  )
  assert.throws(
    () => mergeBunLcovReports(['SF:src/a.ts\nDA:1\nend_of_record'], REPO_ROOT),
    /Invalid Bun coverage counter/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nDA:1,99999999999999999999\nend_of_record'],
        REPO_ROOT,
      ),
    /Invalid Bun coverage counter/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(['SF:src/a.ts\nFNDA:5\nend_of_record'], REPO_ROOT),
    /Invalid Bun coverage counter/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        [
          `SF:src/a.ts\nDA:1,${Number.MAX_SAFE_INTEGER}\nend_of_record`,
          'SF:src/a.ts\nDA:1,1\nend_of_record',
        ],
        REPO_ROOT,
      ),
    /Invalid merged Bun coverage counter/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        [
          `SF:src/a.ts\nFN:1,f\nFNDA:${Number.MAX_SAFE_INTEGER},f\nend_of_record`,
          'SF:src/a.ts\nFN:1,f\nFNDA:1,f\nend_of_record',
        ],
        REPO_ROOT,
      ),
    /Invalid merged Bun coverage counter/,
  )
})

test('mergeBunLcovReports rejects invalid function definitions and mismatched records', () => {
  assert.throws(
    () =>
      mergeBunLcovReports(['SF:src/a.ts\nFN:noLine\nend_of_record'], REPO_ROOT),
    /Invalid Bun function definition/,
  )
  assert.throws(
    () => mergeBunLcovReports(['SF:src/a.ts\nFN:1,\nend_of_record'], REPO_ROOT),
    /Invalid Bun function definition/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nFN:1,dup\nFN:1,dup\nend_of_record'],
        REPO_ROOT,
      ),
    /Saw duplicate function definitions/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nDA:1,1\nLF:2\nend_of_record'],
        REPO_ROOT,
      ),
    /Incomplete Bun coverage identities/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nFN:1,only\nFNF:2\nend_of_record'],
        REPO_ROOT,
      ),
    /Incomplete Bun coverage identities/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nFNDA:1,missing\nend_of_record'],
        REPO_ROOT,
      ),
    /Saw unmatched counts for missing/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nFN:1,dup\nFNDA:1,dup\nFNDA:2,dup\nend_of_record'],
        REPO_ROOT,
      ),
    /Saw unmatched counts for dup/,
  )
})

test('mergeBunLcovReports rejects invalid or incompatible function summaries', () => {
  assert.throws(
    () => mergeBunLcovReports(['SF:src/a.ts\nFNF:2\nend_of_record'], REPO_ROOT),
    /Invalid Bun function summary/,
  )
  assert.throws(
    () => mergeBunLcovReports(['SF:src/a.ts\nFNH:1\nend_of_record'], REPO_ROOT),
    /Invalid Bun function summary/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        ['SF:src/a.ts\nFNF:1\nFNH:2\nend_of_record'],
        REPO_ROOT,
      ),
    /Invalid Bun function summary/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        [
          'SF:src/a.ts\nFNF:1\nFNH:1\nend_of_record',
          'SF:src/a.ts\nFN:1,fnA\nFNDA:1,fnA\nend_of_record',
        ],
        REPO_ROOT,
      ),
    /Incompatible Bun function evidence/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        [
          'SF:src/a.ts\nFN:1,fnA\nFNDA:1,fnA\nend_of_record',
          'SF:src/a.ts\nFNF:1\nFNH:1\nend_of_record',
        ],
        REPO_ROOT,
      ),
    /Incompatible Bun function summaries/,
  )
  assert.throws(
    () =>
      mergeBunLcovReports(
        [
          'SF:src/a.ts\nFNF:1\nFNH:1\nend_of_record',
          'SF:src/a.ts\nFNF:2\nFNH:1\nend_of_record',
        ],
        REPO_ROOT,
      ),
    /Incompatible Bun function summaries/,
  )
})
