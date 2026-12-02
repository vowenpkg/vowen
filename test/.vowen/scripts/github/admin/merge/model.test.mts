import assert from 'node:assert/strict'
import test from 'node:test'

import {
  adminMergeExitCode,
  classifyMergeReceipt,
  hasVerifiedSignature,
  isBoundMergeReceipt,
  isEligibleAdminMerge,
  isMergeReceipt,
  parseAdminMergeArgv,
  parseCheckOutput,
  requiredChecksPassed,
  sameMergeTuple,
} from '../../../../../../.vowen/scripts/github/admin/merge/model.mts'
import type { PullRequestState } from '../../../../../../.vowen/scripts/github/admin/merge/model.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const SHA_UPPER = 'A'.repeat(40)

function makePull(overrides: Partial<PullRequestState> = {}): PullRequestState {
  return {
    baseRef: 'main',
    baseRepo: 'example-org/vowen',
    baseSha: SHA_B,
    draft: false,
    headRef: 'feat/test',
    headSha: SHA_A,
    mergeCommitSha: undefined,
    mergeable: true,
    merged: false,
    number: 42,
    state: 'open',
    ...overrides,
  }
}

test('parseAdminMergeArgv parses valid arguments and normalizes SHA', () => {
  const parsed = parseAdminMergeArgv(
    [
      '--json',
      '--repo-root',
      '/tmp/checkout',
      '--pr',
      '42',
      '--expected-source',
      SHA_UPPER,
    ],
    '/default/root',
  )
  assert.deepEqual(parsed, {
    expectedSource: SHA_A,
    json: true,
    pr: 42,
    repoRoot: '/tmp/checkout',
  })

  const withDefaults = parseAdminMergeArgv(
    ['--pr', '7', '--expected-source', SHA_B],
    '/default/root',
  )
  assert.deepEqual(withDefaults, {
    expectedSource: SHA_B,
    json: false,
    pr: 7,
    repoRoot: '/default/root',
  })
})

test('parseAdminMergeArgv rejects invalid flags and missing values', () => {
  assert.throws(
    () => parseAdminMergeArgv(['--repo-root'], '/default'),
    /Pass a path after --repo-root\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--repo-root', '--json'], '/default'),
    /Pass a path after --repo-root\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--pr', '0'], '/default'),
    /Pass a positive PR number after --pr\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--pr', '99999999999999999999'], '/default'),
    /Pass a positive PR number after --pr\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--pr'], '/default'),
    /Pass a positive PR number after --pr\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--expected-source', 'short'], '/default'),
    /Pass a full 40-character SHA after --expected-source\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--expected-source'], '/default'),
    /Pass a full 40-character SHA after --expected-source\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--bogus'], '/default'),
    /Unknown admin merge option: --bogus/,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--pr', '5'], '/default'),
    /Both --pr and --expected-source are required\./,
  )
  assert.throws(
    () => parseAdminMergeArgv(['--expected-source', SHA_A], '/default'),
    /Both --pr and --expected-source are required\./,
  )
})

test('isEligibleAdminMerge enforces all pull request eligibility checks', () => {
  const config = {
    baseBranch: 'main',
    baseRepo: 'Example-Org/Vowen',
    expectedSource: SHA_UPPER,
    pr: 42,
  }
  assert.equal(isEligibleAdminMerge(makePull(), config), true)
  assert.equal(isEligibleAdminMerge(makePull({ number: 43 }), config), false)
  assert.equal(
    isEligibleAdminMerge(makePull({ baseRepo: 'other/repo' }), config),
    false,
  )
  assert.equal(
    isEligibleAdminMerge(makePull({ baseRef: 'dev' }), config),
    false,
  )
  assert.equal(
    isEligibleAdminMerge(makePull({ state: 'closed' }), config),
    false,
  )
  assert.equal(isEligibleAdminMerge(makePull({ draft: true }), config), false)
  assert.equal(
    isEligibleAdminMerge(makePull({ headSha: SHA_B }), config),
    false,
  )
  assert.equal(
    isEligibleAdminMerge(makePull({ baseSha: 'bad' }), config),
    false,
  )
  assert.equal(isEligibleAdminMerge(makePull({ headRef: '' }), config), false)
  assert.equal(
    isEligibleAdminMerge(makePull({ mergeable: false }), config),
    false,
  )
  assert.equal(
    isEligibleAdminMerge(makePull({ mergeable: undefined }), config),
    false,
  )
  assert.equal(isEligibleAdminMerge(makePull({ merged: true }), config), false)
})

test('requiredChecksPassed requires at least one pass and only pass or skipping', () => {
  assert.equal(requiredChecksPassed([]), false)
  assert.equal(
    requiredChecksPassed([{ bucket: 'skipping', name: 'lint' }]),
    false,
  )
  assert.equal(
    requiredChecksPassed([
      { bucket: 'pass', name: 'test' },
      { bucket: 'skipping', name: 'docs' },
    ]),
    true,
  )
  assert.equal(
    requiredChecksPassed([
      { bucket: 'pass', name: 'test' },
      { bucket: 'fail', name: 'lint' },
    ]),
    false,
  )
})

test('parseCheckOutput parses valid arrays and rejects malformed payloads', () => {
  assert.deepEqual(parseCheckOutput('not json'), [])
  assert.deepEqual(parseCheckOutput('{}'), [])
  assert.deepEqual(parseCheckOutput('[null]'), [])
  assert.deepEqual(parseCheckOutput('[[]]'), [])
  assert.deepEqual(parseCheckOutput('["str"]'), [])
  assert.deepEqual(parseCheckOutput('[{"name":"","bucket":"pass"}]'), [])
  assert.deepEqual(parseCheckOutput('[{"name":"ci","bucket":123}]'), [])
  assert.deepEqual(
    parseCheckOutput(
      '[{"name":"ci","bucket":"pass"},{"name":"lint","bucket":"skipping"}]',
    ),
    [
      { bucket: 'pass', name: 'ci' },
      { bucket: 'skipping', name: 'lint' },
    ],
  )
})

test('sameMergeTuple compares PR number, base, and head tuple', () => {
  const before = makePull()
  assert.equal(
    sameMergeTuple(
      before,
      makePull({
        baseRepo: 'EXAMPLE-ORG/VOWEN',
        baseSha: SHA_B.toUpperCase(),
        headSha: SHA_UPPER,
      }),
    ),
    true,
  )
  assert.equal(sameMergeTuple(before, makePull({ number: 99 })), false)
  assert.equal(
    sameMergeTuple(before, makePull({ baseRepo: 'other/repo' })),
    false,
  )
  assert.equal(sameMergeTuple(before, makePull({ baseRef: 'dev' })), false)
  assert.equal(sameMergeTuple(before, makePull({ baseSha: SHA_C })), false)
  assert.equal(sameMergeTuple(before, makePull({ headSha: SHA_C })), false)
})

test('hasVerifiedSignature matches SHA case-insensitively and requires verified', () => {
  assert.equal(
    hasVerifiedSignature({ sha: SHA_UPPER, verified: true }, SHA_A),
    true,
  )
  assert.equal(
    hasVerifiedSignature({ sha: SHA_A, verified: false }, SHA_A),
    false,
  )
  assert.equal(
    hasVerifiedSignature({ sha: SHA_B, verified: true }, SHA_A),
    false,
  )
})

test('isMergeReceipt, isBoundMergeReceipt, and classifyMergeReceipt validate receipts', () => {
  const mergedPull = makePull({
    mergeCommitSha: SHA_C,
    merged: true,
    state: 'closed',
  })
  assert.equal(isMergeReceipt(mergedPull, SHA_UPPER), true)
  assert.equal(
    isMergeReceipt(makePull({ mergeCommitSha: SHA_C, merged: false }), SHA_A),
    false,
  )
  assert.equal(isMergeReceipt(mergedPull, SHA_B), false)
  assert.equal(
    isMergeReceipt(
      makePull({ mergeCommitSha: undefined, merged: true }),
      SHA_A,
    ),
    false,
  )
  assert.equal(
    isMergeReceipt(makePull({ mergeCommitSha: 'short', merged: true }), SHA_A),
    false,
  )

  const record = {
    baseBranch: 'main',
    baseRepo: 'Example-Org/Vowen',
    expectedHeadSha: SHA_UPPER,
    operationStarted: true,
    pr: 42,
  }
  assert.equal(isBoundMergeReceipt(mergedPull, record), true)
  assert.equal(
    isBoundMergeReceipt(mergedPull, {
      ...record,
      confirmedMergeSha: SHA_C.toUpperCase(),
    }),
    true,
  )
  assert.equal(
    isBoundMergeReceipt(mergedPull, {
      ...record,
      confirmedMergeSha: SHA_B,
    }),
    false,
  )
  assert.equal(
    isBoundMergeReceipt(makePull({ mergeCommitSha: undefined, merged: true }), {
      ...record,
      confirmedMergeSha: SHA_C,
    }),
    false,
  )
  assert.equal(isBoundMergeReceipt(mergedPull, { ...record, pr: 99 }), false)
  assert.equal(
    isBoundMergeReceipt(mergedPull, { ...record, baseRepo: 'other/repo' }),
    false,
  )
  assert.equal(
    isBoundMergeReceipt(mergedPull, { ...record, baseBranch: 'dev' }),
    false,
  )
  assert.equal(
    isBoundMergeReceipt(mergedPull, { ...record, expectedHeadSha: SHA_B }),
    false,
  )

  assert.deepEqual(classifyMergeReceipt(mergedPull, record), {
    kind: 'delivered',
    mergeSha: SHA_C,
  })
  assert.deepEqual(classifyMergeReceipt(undefined, record), {
    kind: 'unknown',
  })
  assert.deepEqual(
    classifyMergeReceipt(makePull({ merged: false }), {
      ...record,
      operationStarted: false,
    }),
    { kind: 'not-delivered' },
  )
})

test('adminMergeExitCode returns 0 only when all stages succeeded', () => {
  assert.equal(
    adminMergeExitCode({
      mergeConfirmed: true,
      postMergeCiPersisted: true,
      protectionsRestored: true,
      recoveryCleared: true,
    }),
    0,
  )
  assert.equal(
    adminMergeExitCode({
      mergeConfirmed: false,
      postMergeCiPersisted: true,
      protectionsRestored: true,
      recoveryCleared: true,
    }),
    1,
  )
  assert.equal(
    adminMergeExitCode({
      mergeConfirmed: true,
      postMergeCiPersisted: false,
      protectionsRestored: true,
      recoveryCleared: true,
    }),
    1,
  )
  assert.equal(
    adminMergeExitCode({
      mergeConfirmed: true,
      postMergeCiPersisted: true,
      protectionsRestored: false,
      recoveryCleared: true,
    }),
    1,
  )
  assert.equal(
    adminMergeExitCode({
      mergeConfirmed: true,
      postMergeCiPersisted: true,
      protectionsRestored: true,
      recoveryCleared: false,
    }),
    1,
  )
})
