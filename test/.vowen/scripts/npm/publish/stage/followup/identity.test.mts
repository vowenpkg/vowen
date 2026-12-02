import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isNpmStageFollowupContext,
  isNpmStageFollowupStageEvidence,
  isNpmStageReleaseArtifactIdentity,
  isNpmStageUploadEvidence,
  NPM_STAGE_FOLLOWUP_ARTIFACT,
  PACKAGE_RE,
  parseStageAnnouncements,
  SHA_RE,
  STAGE_ID_RE,
  VERSION_RE,
} from '../../../../../../../.vowen/scripts/npm/publish/stage/followup/identity.mts'

const VALID_STAGE_ID = '11111111-1111-4111-8111-111111111111'
const VALID_SHA1 = 'a'.repeat(40)
const VALID_SHA512 = `${'A'.repeat(86)}==`

function makeContext(overrides: Record<string, unknown> = {}) {
  return {
    repository: 'owner/repo',
    defaultBranch: 'main',
    publishRunId: 101,
    publishRunAttempt: 1,
    taskName: 'publish-npm',
    sourceSha: VALID_SHA1,
    ...overrides,
  }
}

function makeUploadEvidence(overrides: Record<string, unknown> = {}) {
  return {
    distTag: 'latest',
    name: '@scope/pkg-name',
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    stageSha512: VALID_SHA512,
    version: '1.2.3-beta.1+build.5',
    ...overrides,
  }
}

test('exported patterns and constants validate expected shapes', () => {
  assert.equal(NPM_STAGE_FOLLOWUP_ARTIFACT, 'stage-followup.json')
  assert.equal(STAGE_ID_RE.test(VALID_STAGE_ID), true)
  assert.equal(STAGE_ID_RE.test('11111111-1111-9111-8111-111111111111'), false)
  assert.equal(SHA_RE.test(VALID_SHA1), true)
  assert.equal(SHA_RE.test('z'.repeat(40)), false)
  assert.equal(PACKAGE_RE.test('plain-pkg'), true)
  assert.equal(PACKAGE_RE.test('@scope/pkg.name_1'), true)
  assert.equal(PACKAGE_RE.test('@scope/'), false)
  assert.equal(VERSION_RE.test('0.0.1'), true)
  assert.equal(VERSION_RE.test('1.2.3-alpha.1+meta.2'), true)
  assert.equal(VERSION_RE.test('01.2.3'), false)
})

test('parseStageAnnouncements extracts unscoped and scoped packages', () => {
  const logs = [
    'unrelated output line',
    `2026-01-01T00:00:00Z + plain-pkg@1.0.0 (staged with id ${VALID_STAGE_ID})`,
    '2026-01-01T00:00:01Z + @scope/my-pkg@2.3.4-rc.1 (staged with id 22222222-2222-7222-9222-222222222222) extra',
    '+ bad@1.0.0 (staged with id short)',
  ].join('\n')

  assert.deepEqual(parseStageAnnouncements(logs), [
    {
      name: 'plain-pkg',
      stageId: VALID_STAGE_ID,
      version: '1.0.0',
    },
    {
      name: '@scope/my-pkg',
      stageId: '22222222-2222-7222-9222-222222222222',
      version: '2.3.4-rc.1',
    },
  ])
  assert.deepEqual(parseStageAnnouncements('no announcements here'), [])
})

test('isNpmStageReleaseArtifactIdentity validates own positive integer fields and attempt ordering', () => {
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 10,
      runId: 20,
      runAttempt: 2,
      qualificationRunAttempt: 2,
    }),
    true,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 10,
      runId: 20,
      runAttempt: 2,
      qualificationRunAttempt: 3,
    }),
    true,
  )

  for (const invalid of [null, undefined, 'str', 42, []]) {
    assert.equal(isNpmStageReleaseArtifactIdentity(invalid), false)
  }

  // Inherited property must not satisfy Object.hasOwn checks.
  const inherited = Object.create({ qualificationRunAttempt: 2 })
  inherited.artifactId = 10
  inherited.runId = 20
  inherited.runAttempt = 1
  assert.equal(isNpmStageReleaseArtifactIdentity(inherited), false)

  // Missing each required property or invalid integer / ordering.
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      runId: 20,
      runAttempt: 1,
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 0,
      runId: 20,
      runAttempt: 1,
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 1.5,
      runId: 20,
      runAttempt: 1,
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: Number.MAX_SAFE_INTEGER + 1,
      runId: 20,
      runAttempt: 1,
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 10,
      runId: -1,
      runAttempt: 1,
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 10,
      runId: 20,
      runAttempt: '1',
      qualificationRunAttempt: 1,
    }),
    false,
  )
  assert.equal(
    isNpmStageReleaseArtifactIdentity({
      artifactId: 10,
      runId: 20,
      runAttempt: 3,
      qualificationRunAttempt: 2,
    }),
    false,
  )
})

test('isNpmStageFollowupContext validates repository, branch, task, sourceSha, and run IDs', () => {
  assert.equal(isNpmStageFollowupContext(makeContext()), true)

  for (const invalid of [null, undefined, 'str', 123, []]) {
    assert.equal(isNpmStageFollowupContext(invalid), false)
  }

  const invalidCases: Array<Record<string, unknown>> = [
    { repository: 123 },
    { repository: 'noslash' },
    { repository: '-bad/repo' },
    { defaultBranch: 123 },
    { defaultBranch: '   ' },
    { taskName: null },
    { taskName: '' },
    { sourceSha: 42 },
    { sourceSha: 'abc' },
    { publishRunId: 0 },
    { publishRunAttempt: 0 },
    { publishRunAttempt: 1.2 },
  ]
  for (const overrides of invalidCases) {
    assert.equal(isNpmStageFollowupContext(makeContext(overrides)), false)
  }
})

test('isNpmStageUploadEvidence and isNpmStageFollowupStageEvidence validate stage records', () => {
  const valid = makeUploadEvidence()
  assert.equal(isNpmStageUploadEvidence(valid), true)
  assert.equal(isNpmStageFollowupStageEvidence(valid), true)

  for (const invalid of [null, undefined, 'str', 42, []]) {
    assert.equal(isNpmStageUploadEvidence(invalid), false)
    assert.equal(isNpmStageFollowupStageEvidence(invalid), false)
  }

  const invalidUploadCases: Array<Record<string, unknown>> = [
    { name: 123 },
    { name: '@bad/' },
    { version: 123 },
    { version: '01.0.0' },
    { stageId: 123 },
    { stageId: 'not-a-uuid' },
    { stageSha1: 123 },
    { stageSha1: 'bad' },
    { stageSha512: 123 },
    { stageSha512: 'not-sha512' },
    { distTag: 123 },
    { distTag: '   ' },
  ]
  for (const overrides of invalidUploadCases) {
    const candidate = makeUploadEvidence(overrides)
    assert.equal(isNpmStageUploadEvidence(candidate), false)
    assert.equal(isNpmStageFollowupStageEvidence(candidate), false)
  }

  assert.equal(
    isNpmStageFollowupStageEvidence({
      ...valid,
      releaseArtifact: {
        artifactId: 1,
        runId: 2,
        runAttempt: 1,
        qualificationRunAttempt: 1,
      },
    }),
    true,
  )
  assert.equal(
    isNpmStageFollowupStageEvidence({
      ...valid,
      releaseArtifact: {
        artifactId: 1,
        runId: 2,
        runAttempt: 2,
        qualificationRunAttempt: 1,
      },
    }),
    false,
  )
  assert.equal(
    isNpmStageFollowupStageEvidence({
      ...valid,
      releaseArtifact: undefined,
    }),
    false,
  )
})
