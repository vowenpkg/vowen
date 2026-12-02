import assert from 'node:assert/strict'
import test from 'node:test'

import { commitFailureSummary } from '../../../../../.vowen/scripts/git/commit/failure.mts'

test('commitFailureSummary selects lines starting from the first failure marker and filters footers', () => {
  const output = [
    'info: running pre-commit hook',
    'warning: unrelated notice',
    'ERROR: typecheck failed   ',
    '',
    '  src/app.ts(10,2): error TS2322',
    'ELIFECYCLE Command failed with exit code 1.',
    'ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL something',
    'Node v22.11.0',
    'Node.js v26.12.0',
    'line 3',
    'line 4',
    'line 5',
    'line 6',
    'line 7 should be truncated',
  ].join('\r\n')

  assert.equal(
    commitFailureSummary(output),
    [
      'ERROR: typecheck failed',
      '  src/app.ts(10,2): error TS2322',
      'line 3',
      'line 4',
      'line 5',
      'line 6',
    ].join('\n'),
  )
})

test('commitFailureSummary matches all marker variants and falls back to start when unmarked', () => {
  assert.equal(
    commitFailureSummary('preamble\n✖ lint failed\ndetails'),
    '✖ lint failed\ndetails',
  )
  assert.equal(
    commitFailureSummary('preamble\n× check failed'),
    '× check failed',
  )
  assert.equal(
    commitFailureSummary('preamble\nremote: hook rejected push'),
    'remote: hook rejected push',
  )
  assert.equal(
    commitFailureSummary('first line\nsecond line'),
    'first line\nsecond line',
  )
})

test('commitFailureSummary truncates to 1200 chars and falls back to metadata or default message', () => {
  const longLine = `fatal: ${'x'.repeat(1300)}`
  const truncated = commitFailureSummary(longLine)
  assert.equal(truncated.length, 1200)
  assert.ok(truncated.startsWith('fatal: '))

  assert.equal(
    commitFailureSummary('\n  \nELIFECYCLE fail\nNode.js v26.0.0\n', {
      metadata: '  hook exited 1  ',
    }),
    'hook exited 1',
  )

  const longMeta = 'm'.repeat(1300)
  assert.equal(commitFailureSummary('', { metadata: longMeta }).length, 1200)

  assert.equal(
    commitFailureSummary('', { metadata: '   ' }),
    'Git commit failed without diagnostic output.',
  )
  assert.equal(
    commitFailureSummary(''),
    'Git commit failed without diagnostic output.',
  )
})
