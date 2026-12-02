import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseReleaseArtifactProducer,
  assertReleaseArtifactProducerSuccessor,
} from '../../../../../.vowen/scripts/release/record/producer.mts'
import type { ReleaseRecord } from '../../../../../.vowen/scripts/release/record/model.mts'

const VALID_WORKFLOW = '.github/workflows/publish-npm.yml'
const VALID_DISPATCH_ID = '11111111-1111-4111-8111-111111111111'
const VALID_DISPATCH_ID_2 = '22222222-2222-4222-8222-222222222222'
const VALID_SHA = 'a'.repeat(40)
const VALID_INTEGRITY = `sha1-${'b'.repeat(40)}`

function makeReservedRecord(
  overrides: Partial<ReleaseRecord> = {},
): ReleaseRecord {
  return {
    registry: 'npm',
    name: '@vowen/test',
    version: '1.0.0',
    sourceSha: VALID_SHA,
    schemaVersion: 1,
    revision: 'rev-1',
    state: 'reserved',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

test('parseReleaseArtifactProducer accepts dispatch-only, runId-only, and full coordinates', () => {
  assert.deepEqual(
    parseReleaseArtifactProducer({
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
    }),
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
    },
  )

  assert.deepEqual(
    parseReleaseArtifactProducer({
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 42,
    }),
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 42,
    },
  )

  assert.deepEqual(
    parseReleaseArtifactProducer({
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 42,
      qualificationRunAttempt: 2,
      artifactId: 99,
      runAttempt: 2,
    }),
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 42,
      qualificationRunAttempt: 2,
      artifactId: 99,
      runAttempt: 2,
    },
  )
})

test('parseReleaseArtifactProducer rejects non-objects and invalid fields', () => {
  for (const bad of [null, undefined, 'str', 123, []]) {
    assert.throws(() => parseReleaseArtifactProducer(bad), {
      name: 'TypeError',
      message: 'Release artifact producer must be an object.',
    })
  }

  const invalidCases: Array<Record<string, unknown>> = [
    // Extra unknown field
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      extra: true,
    },
    // Invalid workflow path
    {
      workflowPath: '.github/workflows/bad.txt',
      dispatchId: VALID_DISPATCH_ID,
    },
    // Non-string dispatchId
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: 123,
    },
    // Non-v4 UUID dispatchId
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: '11111111-1111-1111-8111-111111111111',
    },
    // Invalid runId without selection
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 0,
    },
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 1.5,
    },
    // Selection coordinates missing runId or incomplete
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      qualificationRunAttempt: 1,
      artifactId: 10,
      runAttempt: 1,
    },
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 10,
      artifactId: 10,
    },
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 10,
      qualificationRunAttempt: 0,
      artifactId: 10,
      runAttempt: 1,
    },
    // qualificationRunAttempt < runAttempt
    {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 10,
      qualificationRunAttempt: 1,
      artifactId: 10,
      runAttempt: 2,
    },
  ]

  for (const candidate of invalidCases) {
    assert.throws(() => parseReleaseArtifactProducer(candidate), {
      name: 'TypeError',
      message: 'Release artifact producer identity is invalid.',
    })
  }
})

test('assertReleaseArtifactProducerSuccessor handles non-reserved transitions', () => {
  const producer = {
    workflowPath: VALID_WORKFLOW,
    dispatchId: VALID_DISPATCH_ID,
    runId: 10,
  }
  const previous = makeReservedRecord({
    previousRevision: 'rev-0',
    artifactProducer: producer,
  })
  const nextUploading = makeReservedRecord({
    state: 'uploading',
    operation: 'op-1',
    integrity: VALID_INTEGRITY,
    previousRevision: 'rev-1',
    revision: 'rev-2',
    artifactProducer: { ...producer },
  })
  assert.equal(
    assertReleaseArtifactProducerSuccessor(previous, nextUploading),
    false,
  )

  const changedProducer = makeReservedRecord({
    state: 'uploading',
    operation: 'op-1',
    integrity: VALID_INTEGRITY,
    previousRevision: 'rev-1',
    revision: 'rev-2',
    artifactProducer: {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID_2,
      runId: 10,
    },
  })
  assert.throws(
    () => assertReleaseArtifactProducerSuccessor(previous, changedProducer),
    { message: 'Release state transition changed its artifact producer.' },
  )
})

test('assertReleaseArtifactProducerSuccessor enforces monotonic reserved updates', () => {
  const base = makeReservedRecord()
  const withDispatch = makeReservedRecord({
    previousRevision: 'rev-1',
    revision: 'rev-2',
    artifactProducer: {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
    },
  })
  assert.equal(assertReleaseArtifactProducerSuccessor(base, withDispatch), true)

  const withRunId = makeReservedRecord({
    previousRevision: 'rev-2',
    revision: 'rev-3',
    artifactProducer: {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 55,
    },
  })
  assert.equal(
    assertReleaseArtifactProducerSuccessor(withDispatch, withRunId),
    true,
  )

  const withArtifact = makeReservedRecord({
    previousRevision: 'rev-3',
    revision: 'rev-4',
    artifactProducer: {
      workflowPath: VALID_WORKFLOW,
      dispatchId: VALID_DISPATCH_ID,
      runId: 55,
      qualificationRunAttempt: 1,
      artifactId: 77,
      runAttempt: 1,
    },
  })
  assert.equal(
    assertReleaseArtifactProducerSuccessor(withRunId, withArtifact),
    true,
  )

  // Missing after producer
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        base,
        makeReservedRecord({ previousRevision: 'rev-1', revision: 'rev-2' }),
      ),
    {
      message:
        'Reserved release update must only advance its artifact producer.',
    },
  )

  // Unchanged producer
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        withDispatch,
        makeReservedRecord({
          previousRevision: 'rev-2',
          revision: 'rev-3',
          artifactProducer: { ...withDispatch.artifactProducer! },
        }),
      ),
    {
      message:
        'Reserved release update must only advance its artifact producer.',
    },
  )

  // Non-producer field changed during reserved update
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        base,
        makeReservedRecord({
          version: '1.0.1',
          previousRevision: 'rev-1',
          revision: 'rev-2',
          artifactProducer: {
            workflowPath: VALID_WORKFLOW,
            dispatchId: VALID_DISPATCH_ID,
          },
        }),
      ),
    {
      message:
        'Reserved release update must only advance its artifact producer.',
    },
  )

  // Recording runId before dispatch intent
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        base,
        makeReservedRecord({
          previousRevision: 'rev-1',
          revision: 'rev-2',
          artifactProducer: {
            workflowPath: VALID_WORKFLOW,
            dispatchId: VALID_DISPATCH_ID,
            runId: 55,
          },
        }),
      ),
    { message: 'Record the producer dispatch intent before its run ID.' },
  )

  // Mutating an already recorded producer field
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        withRunId,
        makeReservedRecord({
          previousRevision: 'rev-3',
          revision: 'rev-4',
          artifactProducer: {
            workflowPath: VALID_WORKFLOW,
            dispatchId: VALID_DISPATCH_ID,
            runId: 56,
          },
        }),
      ),
    { message: 'Release artifact producer history is not monotonic.' },
  )

  // Skipping directly from dispatch-only to artifactId without prior runId
  assert.throws(
    () =>
      assertReleaseArtifactProducerSuccessor(
        withDispatch,
        makeReservedRecord({
          previousRevision: 'rev-2',
          revision: 'rev-3',
          artifactProducer: {
            workflowPath: VALID_WORKFLOW,
            dispatchId: VALID_DISPATCH_ID,
            runId: 55,
            qualificationRunAttempt: 1,
            artifactId: 77,
            runAttempt: 1,
          },
        }),
      ),
    { message: 'Release artifact producer history is not monotonic.' },
  )
})
