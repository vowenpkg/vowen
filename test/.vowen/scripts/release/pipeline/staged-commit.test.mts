import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STAGED_SHA_STAGE,
  STATE_FILE_RELATIVE_PATH,
  isCommitSha,
  stagedShaFromReceipt,
  stagedShaFromStateText,
} from '../../../../../.vowen/scripts/release/pipeline/staged-commit.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = '0123456789abcdef'.repeat(2) + '01234567'

test('constants identify the stage-publish stage and state relative path', () => {
  assert.equal(STAGED_SHA_STAGE, 'stage-publish')
  assert.equal(
    STATE_FILE_RELATIVE_PATH,
    '.cache/vowen/socket-release-pipeline/state.json',
  )
})

test('isCommitSha accepts only 40-char lowercase hex commit shas', () => {
  assert.equal(isCommitSha(SHA_A), true)
  assert.equal(isCommitSha(SHA_B), true)
  assert.equal(isCommitSha('a'.repeat(39)), false)
  assert.equal(isCommitSha('a'.repeat(41)), false)
  assert.equal(isCommitSha('A'.repeat(40)), false)
  assert.equal(isCommitSha('g'.repeat(40)), false)
  assert.equal(isCommitSha(undefined), false)
  assert.equal(isCommitSha(null), false)
  assert.equal(isCommitSha(123), false)
})

test('stagedShaFromReceipt returns stagedSha only for non-dry passed receipts matching targetVersion', () => {
  assert.equal(
    stagedShaFromReceipt(undefined, { targetVersion: '1.2.3' }),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: true, key: '1.2.3', stagedSha: SHA_A, status: 'passed' },
      { targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: false, key: '1.2.3', stagedSha: SHA_A, status: 'failed' },
      { targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: false, key: '1.2.2', stagedSha: SHA_A, status: 'passed' },
      { targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: false, key: '1.2.3', stagedSha: 'abc1234', status: 'passed' },
      { targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: false, key: '1.2.3', status: 'passed' },
      { targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromReceipt(
      { dryRun: false, key: '1.2.3', stagedSha: SHA_A, status: 'passed' },
      { targetVersion: '1.2.3' },
    ),
    SHA_A,
  )
})

test('stagedShaFromStateText is total across malformed, mismatched, and valid state payloads', () => {
  assert.equal(
    stagedShaFromStateText('{bad-json', { targetVersion: '1.2.3' }),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText('null', { targetVersion: '1.2.3' }),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText('123', { targetVersion: '1.2.3' }),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText(
      JSON.stringify({
        packageName: 'other-pkg',
        stages: {
          'stage-publish': {
            dryRun: false,
            key: '1.2.3',
            stagedSha: SHA_A,
            status: 'passed',
          },
        },
      }),
      { packageName: 'vowen', targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText(JSON.stringify({ packageName: 'vowen' }), {
      packageName: 'vowen',
      targetVersion: '1.2.3',
    }),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText(
      JSON.stringify({ packageName: 'vowen', stages: null }),
      { packageName: 'vowen', targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText(
      JSON.stringify({
        packageName: 'vowen',
        stages: { 'stage-publish': 'not-an-object' },
      }),
      { packageName: 'vowen', targetVersion: '1.2.3' },
    ),
    undefined,
  )
  assert.equal(
    stagedShaFromStateText(
      JSON.stringify({
        packageName: 'vowen',
        stages: {
          'stage-publish': {
            dryRun: false,
            key: '1.2.3',
            stagedSha: SHA_B,
            status: 'passed',
          },
        },
      }),
      { packageName: 'vowen', targetVersion: '1.2.3' },
    ),
    SHA_B,
  )
  assert.equal(
    stagedShaFromStateText(
      JSON.stringify({
        stages: {
          'stage-publish': {
            dryRun: false,
            key: '1.2.3',
            stagedSha: SHA_A,
            status: 'passed',
          },
        },
      }),
      { packageName: 'vowen', targetVersion: '1.2.3' },
    ),
    SHA_A,
  )
})
