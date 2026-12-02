import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createNpmStageEvidenceRecorder,
  followupPath,
  parseNpmStageFollowupArtifact,
  readNpmStageFollowupArtifact,
  writeNpmStageFollowupArtifact,
} from '../../../../../../../.vowen/scripts/npm/publish/stage/followup/evidence.mts'
import { NPM_STAGE_FOLLOWUP_ARTIFACT } from '../../../../../../../.vowen/scripts/npm/publish/stage/followup/identity.mts'

const STAGE_ID_1 = '11111111-1111-4111-8111-111111111111'
const STAGE_ID_2 = '22222222-2222-4222-8222-222222222222'
const SOURCE_SHA = 'a'.repeat(40)
const SHA1_1 = 'b'.repeat(40)
const SHA1_2 = 'c'.repeat(40)
const SHA512_1 = `${'A'.repeat(86)}==`
const SHA512_2 = `${'B'.repeat(86)}==`

function makeStage(overrides: Record<string, unknown> = {}) {
  return {
    distTag: 'latest',
    name: 'pkg-one',
    stageId: STAGE_ID_1,
    stageSha1: SHA1_1,
    stageSha512: SHA512_1,
    version: '1.0.0',
    ...overrides,
  }
}

function makeArtifact(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1 as const,
    status: 'uploaded' as const,
    repository: 'owner/repo',
    defaultBranch: 'main',
    publishRunId: 500,
    publishRunAttempt: 1,
    taskName: 'publish-npm',
    sourceSha: SOURCE_SHA,
    stages: [makeStage()],
    ...overrides,
  }
}

test('followupPath builds path under .cache/vowen/npm-publish', () => {
  assert.equal(
    followupPath('/tmp/work', NPM_STAGE_FOLLOWUP_ARTIFACT),
    path.join(
      '/tmp/work',
      '.cache',
      'vowen',
      'npm-publish',
      'stage-followup.json',
    ),
  )
})

test('writeNpmStageFollowupArtifact and readNpmStageFollowupArtifact round-trip valid artifact', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-stage-evidence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const written = writeNpmStageFollowupArtifact({
    cwd: dir,
    repository: 'owner/repo',
    defaultBranch: 'main',
    publishRunId: 500,
    publishRunAttempt: 1,
    taskName: 'publish-npm',
    sourceSha: SOURCE_SHA,
    stages: [makeStage()],
  })

  assert.equal(written.schemaVersion, 1)
  assert.equal(written.status, 'uploaded')
  assert.deepEqual(readNpmStageFollowupArtifact(dir), written)

  const filePath = followupPath(dir, NPM_STAGE_FOLLOWUP_ARTIFACT)
  assert.equal(existsSync(filePath), true)
  assert.deepEqual(JSON.parse(readFileSync(filePath, 'utf8')), written)
})

test('writeNpmStageFollowupArtifact rejects invalid identity, empty stages, invalid stage, and duplicates', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-stage-evidence-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () =>
      writeNpmStageFollowupArtifact({
        cwd: dir,
        repository: 'invalid-repo',
        defaultBranch: 'main',
        publishRunId: 500,
        publishRunAttempt: 1,
        taskName: 'publish-npm',
        sourceSha: SOURCE_SHA,
        stages: [makeStage()],
      }),
    /Invalid npm stage artifact identity\./u,
  )

  assert.throws(
    () =>
      writeNpmStageFollowupArtifact({
        cwd: dir,
        repository: 'owner/repo',
        defaultBranch: 'main',
        publishRunId: 500,
        publishRunAttempt: 1,
        taskName: 'publish-npm',
        sourceSha: SOURCE_SHA,
        stages: [],
      }),
    /Invalid npm stage artifact identity\./u,
  )

  assert.throws(
    () =>
      writeNpmStageFollowupArtifact({
        cwd: dir,
        repository: 'owner/repo',
        defaultBranch: 'main',
        publishRunId: 500,
        publishRunAttempt: 1,
        taskName: 'publish-npm',
        sourceSha: SOURCE_SHA,
        stages: [makeStage({ stageId: 'bad-id' })],
      }),
    /Invalid exact npm stage upload evidence\./u,
  )

  assert.throws(
    () =>
      writeNpmStageFollowupArtifact({
        cwd: dir,
        repository: 'owner/repo',
        defaultBranch: 'main',
        publishRunId: 500,
        publishRunAttempt: 1,
        taskName: 'publish-npm',
        sourceSha: SOURCE_SHA,
        stages: [
          makeStage({ name: 'pkg-a', stageId: STAGE_ID_1 }),
          makeStage({ name: 'pkg-b', stageId: STAGE_ID_1.toUpperCase() }),
        ],
      }),
    /Staged upload evidence contains a duplicate stage or package\./u,
  )
})

test('parseNpmStageFollowupArtifact validates structure, identity, stages, and uniqueness', () => {
  const valid = makeArtifact()
  assert.deepEqual(parseNpmStageFollowupArtifact(valid), valid)

  for (const malformed of [
    null,
    'str',
    [],
    makeArtifact({ schemaVersion: 2 }),
    makeArtifact({ status: 'pending' }),
    makeArtifact({ stages: 'not-array' }),
  ]) {
    assert.throws(
      () => parseNpmStageFollowupArtifact(malformed),
      /Staged upload evidence artifact is malformed\./u,
    )
  }

  assert.throws(
    () => parseNpmStageFollowupArtifact(makeArtifact({ repository: 'bad' })),
    /Staged upload evidence artifact identity is invalid\./u,
  )

  assert.throws(
    () => parseNpmStageFollowupArtifact(makeArtifact({ stages: [] })),
    /Staged upload evidence is empty\./u,
  )

  assert.throws(
    () =>
      parseNpmStageFollowupArtifact(
        makeArtifact({ stages: [makeStage({ version: '01.0.0' })] }),
      ),
    /Staged upload evidence is invalid\./u,
  )

  assert.throws(
    () =>
      parseNpmStageFollowupArtifact(
        makeArtifact({
          stages: [
            makeStage({ name: 'pkg-one', stageId: STAGE_ID_1 }),
            makeStage({ name: 'pkg-one', stageId: STAGE_ID_2 }),
          ],
        }),
      ),
    /Staged upload evidence contains a duplicate stage or package\./u,
  )
})

test('readNpmStageFollowupArtifact throws on missing file or invalid JSON', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-stage-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(() => readNpmStageFollowupArtifact(dir))

  const filePath = followupPath(dir, NPM_STAGE_FOLLOWUP_ARTIFACT)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '{not-json')
  assert.throws(() => readNpmStageFollowupArtifact(dir))
})

test('createNpmStageEvidenceRecorder handles dryRun, non-GHA, validation errors, and multi-stage recording', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-stage-recorder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const baseEnv: NodeJS.ProcessEnv = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'owner/repo',
    DEFAULT_BRANCH: 'main',
    GITHUB_RUN_ID: '777',
    GITHUB_RUN_ATTEMPT: '2',
    PUBLISH_TASK_NAME: 'publish-npm',
    GITHUB_REF: 'refs/heads/main',
  }

  assert.equal(
    createNpmStageEvidenceRecorder({
      cwd: dir,
      dryRun: true,
      env: baseEnv,
      sourceSha: SOURCE_SHA,
    }),
    undefined,
  )
  assert.equal(
    createNpmStageEvidenceRecorder({
      cwd: dir,
      dryRun: false,
      env: { ...baseEnv, GITHUB_ACTIONS: 'false' },
      sourceSha: SOURCE_SHA,
    }),
    undefined,
  )

  assert.throws(
    () =>
      createNpmStageEvidenceRecorder({
        cwd: dir,
        dryRun: false,
        env: baseEnv,
        sourceSha: SOURCE_SHA,
        releaseArtifact: undefined,
      }),
    /Invalid selected npm release artifact identity\./u,
  )

  assert.throws(
    () =>
      createNpmStageEvidenceRecorder({
        cwd: dir,
        dryRun: false,
        env: { ...baseEnv, GITHUB_REF: 'refs/heads/feature' },
        sourceSha: SOURCE_SHA,
      }),
    /Invalid npm upload context\./u,
  )

  assert.throws(
    () =>
      createNpmStageEvidenceRecorder({
        cwd: dir,
        dryRun: false,
        env: baseEnv,
        sourceSha: undefined,
      }),
    /Invalid npm upload context\./u,
  )

  // Recorder without releaseArtifact records plain stage and accumulates multiple stages.
  const recorder = createNpmStageEvidenceRecorder({
    cwd: dir,
    dryRun: false,
    env: baseEnv,
    sourceSha: SOURCE_SHA,
  })
  assert.ok(recorder)

  const stage1 = makeStage()
  const stage2 = makeStage({
    name: 'pkg-two',
    stageId: STAGE_ID_2,
    stageSha1: SHA1_2,
    stageSha512: SHA512_2,
  })
  recorder(stage1)
  recorder(stage2)

  const saved = readNpmStageFollowupArtifact(dir)
  assert.deepEqual(saved.stages, [stage1, stage2])

  // Creating another recorder when artifact already exists throws.
  assert.throws(
    () =>
      createNpmStageEvidenceRecorder({
        cwd: dir,
        dryRun: false,
        env: baseEnv,
        sourceSha: SOURCE_SHA,
      }),
    /Staged upload evidence already exists\./u,
  )

  // Fresh directory with valid releaseArtifact clones releaseArtifact onto each recorded stage.
  const dir2 = mkdtempSync(path.join(os.tmpdir(), 'npm-stage-recorder-ra-'))
  t.after(() => rmSync(dir2, { recursive: true, force: true }))
  const releaseArtifact = {
    artifactId: 99,
    runId: 777,
    runAttempt: 2,
    qualificationRunAttempt: 3,
  }
  const recorderWithRa = createNpmStageEvidenceRecorder({
    cwd: dir2,
    dryRun: false,
    env: baseEnv,
    sourceSha: SOURCE_SHA,
    releaseArtifact,
  })
  assert.ok(recorderWithRa)
  recorderWithRa(stage1)

  const savedWithRa = readNpmStageFollowupArtifact(dir2)
  assert.deepEqual(savedWithRa.stages, [{ ...stage1, releaseArtifact }])
})
