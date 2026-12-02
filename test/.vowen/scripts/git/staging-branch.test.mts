import assert from 'node:assert/strict'
import test from 'node:test'

import {
  STAGING_BRANCH_MAX_LENGTH,
  STAGING_BRANCH_PREFIX,
  STAGING_COMMIT_TYPES,
  assertStagingBranch,
  stagingBranchFromSubject,
} from '../../../../.vowen/scripts/git/staging-branch.mts'

test('staging branch constants expose expected prefix, length limit, and commit types', () => {
  assert.equal(STAGING_BRANCH_PREFIX, 'staging/')
  assert.equal(STAGING_BRANCH_MAX_LENGTH, 200)
  assert.deepEqual(STAGING_COMMIT_TYPES, [
    'build',
    'chore',
    'ci',
    'docs',
    'feat',
    'fix',
    'perf',
    'refactor',
    'revert',
    'style',
    'test',
  ])
})

test('stagingBranchFromSubject derives canonical branch names for valid subjects', () => {
  assert.equal(
    stagingBranchFromSubject('feat: add staging branch helper'),
    'staging/feat/add-staging-branch-helper',
  )
  assert.equal(
    stagingBranchFromSubject('fix(core-ui)!: handle edge_case 42!'),
    'staging/fix/core-ui/handle-edge-case-42',
  )

  const exactMaxDescription = 'a'.repeat(
    STAGING_BRANCH_MAX_LENGTH - 'staging/chore/'.length,
  )
  const exactBranch = stagingBranchFromSubject(`chore: ${exactMaxDescription}`)
  assert.equal(exactBranch.length, STAGING_BRANCH_MAX_LENGTH)
})

test('stagingBranchFromSubject rejects invalid Conventional Commit subjects', () => {
  const invalidSubjects = [
    'not a conventional commit',
    'FEAT: uppercase type',
    'feat(BadScope): uppercase scope',
    'unknown: unsupported commit type',
    'feat: multiline\ndescription',
    'feat: contains\u0007control',
    'feat: contains\u007fdelete',
  ]

  for (const subject of invalidSubjects) {
    assert.throws(
      () => stagingBranchFromSubject(subject),
      /Staging subject is invalid/,
    )
  }
})

test('stagingBranchFromSubject rejects invalid, uppercase, untrimmed, or unsafe-path descriptions', () => {
  const invalidDescriptions = [
    'feat: ---',
    'feat: Add feature',
    'feat:  leading space',
    'feat: trailing space ',
    'feat: a//b',
    'feat: ./relative',
    'feat: ..',
    'feat: ../escape',
  ]

  for (const subject of invalidDescriptions) {
    assert.throws(
      () => stagingBranchFromSubject(subject),
      /Staging description is invalid/,
    )
  }
})

test('stagingBranchFromSubject rejects branches exceeding max length', () => {
  const tooLongDescription = 'a'.repeat(
    STAGING_BRANCH_MAX_LENGTH - 'staging/feat/'.length + 1,
  )
  assert.throws(
    () => stagingBranchFromSubject(`feat: ${tooLongDescription}`),
    /Staging branch is too long/,
  )
})

test('assertStagingBranch accepts valid 3- and 4-segment canonical staging branches', () => {
  assert.doesNotThrow(() => assertStagingBranch('staging/feat/add-thing'))
  assert.doesNotThrow(() =>
    assertStagingBranch('staging/fix/scope-1/bug-fix-2'),
  )
  assert.doesNotThrow(() =>
    assertStagingBranch(
      `staging/test/${'x'.repeat(STAGING_BRANCH_MAX_LENGTH - 'staging/test/'.length)}`,
    ),
  )
})

test('assertStagingBranch rejects malformed, unknown-type, or oversized branches', () => {
  const invalidBranches = [
    'staging/feat',
    'staging/feat/a/b/c',
    'main/feat/add-thing',
    'staging/unknown/add-thing',
    'staging/feat/Bad',
    'staging/feat/',
    'staging/feat/a--b',
    'staging/feat/-leading',
    `staging/feat/${'a'.repeat(STAGING_BRANCH_MAX_LENGTH - 'staging/feat/'.length + 1)}`,
  ]

  for (const branch of invalidBranches) {
    assert.throws(() => assertStagingBranch(branch), /Staging ref is invalid/)
  }
})
