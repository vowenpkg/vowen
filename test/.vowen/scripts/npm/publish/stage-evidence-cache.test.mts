import assert from 'node:assert/strict'
import test from 'node:test'

import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import {
  cachePublishSourceRunAttempt,
  readCachedPublishStageEvidence,
} from '../../../../../.vowen/scripts/npm/publish/stage-evidence-cache.mts'

const VALID_STAGE_ID = '11111111-1111-4111-8111-111111111111'
const VALID_SOURCE_SHA = 'a'.repeat(40)
const VALID_COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'
const VALID_SPEC_HASH = 'c'.repeat(64)

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: 'Owner/Repo',
    taskName: 'publish-npm',
    coordinatorId: VALID_COORDINATOR_ID,
    specHash: VALID_SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [1],
    dispatchRunId: 500,
    publishSourceRunAttempt: 2,
    targetVersion: '1.2.3-rc.1',
    packageName: '@scope/pkg',
    distTag: 'latest',
    stageId: VALID_STAGE_ID,
    sourceSha: VALID_SOURCE_SHA,
    ...overrides,
  }
}

test('readCachedPublishStageEvidence returns stage evidence when all fields match case-insensitively on repository', () => {
  const journal = makeJournal()
  const evidence = readCachedPublishStageEvidence(
    {
      repository: 'owner/repo',
      runId: 500,
      runAttempt: 2,
      packageName: '@scope/pkg',
    },
    journal,
  )
  assert.deepEqual(evidence, {
    kind: 'stage',
    sourceSha: VALID_SOURCE_SHA,
    stage: {
      stageId: VALID_STAGE_ID,
      name: '@scope/pkg',
      version: '1.2.3-rc.1',
    },
  })
})

test('readCachedPublishStageEvidence returns undefined on any identity or format mismatch', () => {
  const baseConfig = {
    repository: 'owner/repo',
    runId: 500,
    runAttempt: 2,
    packageName: '@scope/pkg',
  }

  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, repository: 'other/repo' },
      makeJournal(),
    ),
    undefined,
  )
  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, runId: 501 },
      makeJournal(),
    ),
    undefined,
  )
  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, runAttempt: 3 },
      makeJournal(),
    ),
    undefined,
  )
  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, packageName: 'other-pkg' },
      makeJournal(),
    ),
    undefined,
  )
  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, runAttempt: 0 },
      makeJournal({ publishSourceRunAttempt: 0 }),
    ),
    undefined,
  )
  assert.equal(
    readCachedPublishStageEvidence(
      { ...baseConfig, runAttempt: 1.5 },
      makeJournal({ publishSourceRunAttempt: 1.5 }),
    ),
    undefined,
  )

  for (const overrides of [
    { stageId: undefined },
    { stageId: 'invalid-stage-id' },
    { sourceSha: undefined },
    { sourceSha: 'short-sha' },
    { targetVersion: undefined },
    { targetVersion: '01.2.3' },
  ] satisfies Array<Partial<NpmPublishJournal>>) {
    assert.equal(
      readCachedPublishStageEvidence(baseConfig, makeJournal(overrides)),
      undefined,
    )
  }
})

test('cachePublishSourceRunAttempt updates publishSourceRunAttempt when evidence matches journal', () => {
  const journal = makeJournal({ publishSourceRunAttempt: undefined })
  const evidence = {
    kind: 'stage' as const,
    sourceSha: VALID_SOURCE_SHA,
    stage: {
      stageId: VALID_STAGE_ID,
      name: '@scope/pkg',
      version: '1.2.3-rc.1',
    },
  }

  const updated = cachePublishSourceRunAttempt(journal, 4, evidence)
  assert.deepEqual(updated, { ...journal, publishSourceRunAttempt: 4 })
})

test('cachePublishSourceRunAttempt returns undefined for invalid runAttempt or mismatched evidence', () => {
  const journal = makeJournal()
  const validEvidence = {
    kind: 'stage' as const,
    sourceSha: VALID_SOURCE_SHA,
    stage: {
      stageId: VALID_STAGE_ID,
      name: '@scope/pkg',
      version: '1.2.3-rc.1',
    },
  }

  assert.equal(
    cachePublishSourceRunAttempt(journal, 0, validEvidence),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 1.5, validEvidence),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 2, {
      ...validEvidence,
      kind: 'other' as 'stage',
    }),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 2, {
      ...validEvidence,
      sourceSha: 'b'.repeat(40),
    }),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 2, {
      ...validEvidence,
      stage: {
        ...validEvidence.stage,
        stageId: '99999999-9999-4999-8999-999999999999',
      },
    }),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 2, {
      ...validEvidence,
      stage: { ...validEvidence.stage, version: '2.0.0' },
    }),
    undefined,
  )
  assert.equal(
    cachePublishSourceRunAttempt(journal, 2, {
      ...validEvidence,
      stage: { ...validEvidence.stage, name: 'other-pkg' },
    }),
    undefined,
  )
})
