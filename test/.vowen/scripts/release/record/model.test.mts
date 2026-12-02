import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  ALLOWED_RELEASE_RECORD_TRANSITIONS,
  RELEASE_RECORD_BRANCH,
  RELEASE_RECORD_STATES,
  assertReleaseIdentity,
  assertReleaseRecordSuccessor,
  isReleaseRecordState,
  parseReleaseRecord,
  releaseRecordPath,
  reserveReleaseRecord,
  transitionReleaseRecord,
  updateReleaseArtifactProducer,
  validateReleaseRecordHistory,
} from '../../../../../.vowen/scripts/release/record/model.mts'
import type {
  ReleaseIdentity,
  ReleaseRecord,
} from '../../../../../.vowen/scripts/release/record/model.mts'

const SOURCE_SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const INTEGRITY_A = `sha1-${'c'.repeat(40)}`
const INTEGRITY_B = `sha1-${'d'.repeat(40)}`
const DISPATCH_ID = '11111111-1111-4111-8111-111111111111'
const WORKFLOW_PATH = '.github/workflows/publish-npm.yml'

function makeIdentity(
  overrides: Partial<ReleaseIdentity> = {},
): ReleaseIdentity {
  return {
    registry: 'npm',
    name: '@vowen/pkg',
    version: '1.2.3',
    sourceSha: SOURCE_SHA,
    ...overrides,
  }
}

test('constants and releaseRecordPath/isReleaseRecordState behave as expected', () => {
  assert.equal(RELEASE_RECORD_BRANCH, 'vowen-release-ledger')
  assert.ok(RELEASE_RECORD_STATES.includes('reserved'))
  assert.deepEqual(ALLOWED_RELEASE_RECORD_TRANSITIONS.published, [])
  assert.deepEqual(ALLOWED_RELEASE_RECORD_TRANSITIONS.abandoned, [])

  const id = makeIdentity()
  const expectedHash = crypto
    .createHash('sha256')
    .update(JSON.stringify([id.registry, id.name, id.version]))
    .digest('hex')
  assert.equal(releaseRecordPath(id), `releases/${expectedHash}.json`)

  assert.equal(isReleaseRecordState('reserved'), true)
  assert.equal(isReleaseRecordState('unknown'), false)
  assert.equal(isReleaseRecordState(123), false)
})

test('parseReleaseRecord validates structure, identity, optional, and state fields', () => {
  for (const nonObject of [null, undefined, 'string', 42, []]) {
    assert.throws(() => parseReleaseRecord(nonObject), {
      name: 'TypeError',
      message: 'Release record must be an object.',
    })
  }

  const base = {
    schemaVersion: 1,
    registry: 'npm',
    name: '@vowen/pkg',
    version: '1.2.3',
    sourceSha: SOURCE_SHA,
    revision: 'rev-1',
    state: 'reserved',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  assert.equal(parseReleaseRecord(base).state, 'reserved')

  const badIdentityFields: Array<Record<string, unknown>> = [
    { ...base, schemaVersion: 2 },
    { ...base, registry: 'cargo' },
    { ...base, name: '' },
    { ...base, name: 123 },
    { ...base, version: '' },
    { ...base, sourceSha: 'short' },
    { ...base, revision: '' },
    { ...base, updatedAt: 'not-a-date' },
    { ...base, updatedAt: 123 },
    { ...base, state: 'bogus' },
  ]
  for (const candidate of badIdentityFields) {
    assert.throws(() => parseReleaseRecord(candidate), {
      name: 'TypeError',
      message: 'Release record identity or state is invalid.',
    })
  }

  // Producer requires previousRevision
  assert.throws(
    () =>
      parseReleaseRecord({
        ...base,
        artifactProducer: {
          workflowPath: WORKFLOW_PATH,
          dispatchId: DISPATCH_ID,
        },
      }),
    {
      name: 'TypeError',
      message: 'A producer requires an existing release reservation.',
    },
  )

  // Optional non-empty string fields
  for (const key of [
    'operation',
    'stageId',
    'integrity',
    'reason',
    'previousRevision',
  ]) {
    assert.throws(() => parseReleaseRecord({ ...base, [key]: '' }), {
      name: 'TypeError',
      message: `Release record ${key} is invalid.`,
    })
    assert.throws(() => parseReleaseRecord({ ...base, [key]: 42 }), {
      name: 'TypeError',
      message: `Release record ${key} is invalid.`,
    })
  }

  // Active state requires operation
  assert.throws(
    () =>
      parseReleaseRecord({
        ...base,
        state: 'uploading',
        integrity: INTEGRITY_A,
      }),
    {
      name: 'TypeError',
      message: 'An active release mutation requires its operation identity.',
    },
  )
  assert.throws(
    () =>
      parseReleaseRecord({
        ...base,
        state: 'approving',
        integrity: INTEGRITY_A,
        stageId: 'stage-1',
      }),
    {
      name: 'TypeError',
      message: 'An active release mutation requires its operation identity.',
    },
  )

  // Invalid integrity format
  assert.throws(
    () => parseReleaseRecord({ ...base, integrity: 'sha256-abc' }),
    {
      name: 'TypeError',
      message: 'Release integrity must identify a SHA-1 artifact digest.',
    },
  )

  // Missing integrity in artifact states
  assert.throws(() => parseReleaseRecord({ ...base, state: 'staged' }), {
    name: 'TypeError',
    message: 'Release artifact integrity is required in this state.',
  })

  // Missing stageId in approval/published states
  assert.throws(
    () =>
      parseReleaseRecord({
        ...base,
        state: 'published',
        integrity: INTEGRITY_A,
      }),
    {
      name: 'TypeError',
      message: 'Release approval requires its exact stage identity.',
    },
  )

  // Missing reason in abandoned state
  assert.throws(() => parseReleaseRecord({ ...base, state: 'abandoned' }), {
    name: 'TypeError',
    message: 'An abandoned release requires a reason.',
  })
})

test('assertReleaseIdentity enforces matching identity and non-abandoned state', () => {
  const id = makeIdentity()
  const reserved = reserveReleaseRecord(id)
  assertReleaseIdentity(reserved, id)

  for (const key of ['registry', 'name', 'version', 'sourceSha'] as const) {
    const mismatch: ReleaseIdentity =
      key === 'registry'
        ? { ...id, registry: 'cargo' as 'npm' }
        : key === 'sourceSha'
          ? { ...id, sourceSha: OTHER_SHA }
          : { ...id, [key]: 'different' }
    assert.throws(() => assertReleaseIdentity(reserved, mismatch), {
      message: `Release record ${key} differs from the reserved identity.`,
    })
  }

  const abandoned = transitionReleaseRecord(reserved, 'abandoned', {
    reason: 'cancelled',
  })
  assert.throws(() => assertReleaseIdentity(abandoned, id), {
    message: `${id.name}@${id.version} is permanently abandoned. Reserve a higher version.`,
  })
})

test('transitionReleaseRecord covers full lifecycle and rejects invalid transitions', () => {
  const id = makeIdentity()
  const reserved = reserveReleaseRecord(id)
  const uploading = transitionReleaseRecord(reserved, 'uploading', {
    integrity: INTEGRITY_A,
  })
  assert.equal(uploading.state, 'uploading')
  assert.ok(uploading.operation)
  assert.equal(uploading.previousRevision, reserved.revision)

  // Active transition requires matching operation
  assert.throws(() => transitionReleaseRecord(uploading, 'staged'), {
    message:
      'Release mutation is in progress or its outcome is unknown. Reconcile its recorded operation before another write.',
  })
  assert.throws(
    () => transitionReleaseRecord(uploading, 'staged', { operation: 'wrong' }),
    {
      message:
        'Release mutation is in progress or its outcome is unknown. Reconcile its recorded operation before another write.',
    },
  )

  const staged = transitionReleaseRecord(uploading, 'staged', {
    operation: uploading.operation,
  })
  assert.equal(staged.state, 'staged')
  assert.equal(staged.operation, undefined)

  // Cannot change integrity or stageId once recorded
  assert.throws(
    () =>
      transitionReleaseRecord(staged, 'approving', {
        integrity: INTEGRITY_B,
        stageId: 'stage-1',
      }),
    { message: 'Release bytes differ from the recorded artifact.' },
  )

  const approving = transitionReleaseRecord(staged, 'approving', {
    stageId: 'stage-1',
  })
  assert.equal(approving.state, 'approving')
  assert.ok(approving.operation)

  assert.throws(
    () =>
      transitionReleaseRecord(approving, 'published', {
        operation: approving.operation,
        stageId: 'stage-2',
      }),
    { message: 'Release stage differs from the recorded stage.' },
  )

  assert.throws(
    () =>
      transitionReleaseRecord(approving, 'abandoned', {
        reason: 'too late',
      }),
    { message: 'Cannot abandon a release after approval has been authorized.' },
  )

  // Disallowed transition in ALLOWED_RELEASE_RECORD_TRANSITIONS
  assert.throws(
    () =>
      transitionReleaseRecord(reserved, 'published', {
        integrity: INTEGRITY_A,
        stageId: 'stage-1',
      }),
    { message: 'Release transition reserved to published is not allowed.' },
  )

  const published = transitionReleaseRecord(approving, 'published', {
    operation: approving.operation,
  })
  assert.equal(published.state, 'published')

  assert.throws(
    () => transitionReleaseRecord(published, 'abandoned', { reason: 'nope' }),
    { message: 'Release state published is terminal.' },
  )

  const abandoned = transitionReleaseRecord(reserved, 'abandoned', {
    reason: 'bad tag',
  })
  assert.throws(
    () =>
      transitionReleaseRecord(abandoned, 'uploading', {
        integrity: INTEGRITY_A,
      }),
    { message: 'Release state abandoned is terminal.' },
  )
})

test('updateReleaseArtifactProducer, assertReleaseRecordSuccessor, and validateReleaseRecordHistory', () => {
  assert.equal(validateReleaseRecordHistory([]), undefined)

  const id = makeIdentity()
  const reserved = reserveReleaseRecord(id)

  const withDispatch = updateReleaseArtifactProducer(reserved, {
    workflowPath: WORKFLOW_PATH,
    dispatchId: DISPATCH_ID,
  })
  assert.equal(withDispatch.previousRevision, reserved.revision)
  assert.equal(withDispatch.artifactProducer?.dispatchId, DISPATCH_ID)

  const withRun = updateReleaseArtifactProducer(withDispatch, {
    workflowPath: WORKFLOW_PATH,
    dispatchId: DISPATCH_ID,
    runId: 100,
  })

  const uploading = transitionReleaseRecord(withRun, 'uploading', {
    integrity: INTEGRITY_A,
  })
  const staged = transitionReleaseRecord(uploading, 'staged', {
    operation: uploading.operation,
  })
  const approving = transitionReleaseRecord(staged, 'approving', {
    stageId: 'stage-1',
  })
  const published = transitionReleaseRecord(approving, 'published', {
    operation: approving.operation,
  })

  assert.equal(
    validateReleaseRecordHistory([
      reserved,
      withDispatch,
      withRun,
      uploading,
      staged,
      approving,
      published,
    ]),
    published,
  )

  // Broken revision chain: wrong previousRevision
  assert.throws(
    () =>
      assertReleaseRecordSuccessor(reserved, {
        ...uploading,
        previousRevision: 'wrong',
      }),
    { message: 'Release history has a broken revision chain.' },
  )

  // Broken revision chain: same revision
  assert.throws(
    () =>
      assertReleaseRecordSuccessor(reserved, {
        ...uploading,
        previousRevision: reserved.revision,
        revision: reserved.revision,
      }),
    { message: 'Release history has a broken revision chain.' },
  )

  // Changed integrity/stageId in successor check directly
  assert.throws(
    () =>
      assertReleaseRecordSuccessor(uploading, {
        ...staged,
        integrity: INTEGRITY_B,
      }),
    { message: 'Release history changed its recorded artifact identity.' },
  )
  assert.throws(
    () =>
      assertReleaseRecordSuccessor(approving, {
        ...published,
        stageId: 'stage-other',
      }),
    { message: 'Release history changed its recorded artifact identity.' },
  )

  // Duplicate revision in history
  const dupRevisionRecord: ReleaseRecord = {
    ...uploading,
    previousRevision: reserved.revision,
    revision: reserved.revision,
  }
  assert.throws(
    () => validateReleaseRecordHistory([reserved, dupRevisionRecord]),
    { message: 'Release history reuses a revision. Publication is blocked.' },
  )

  // History must start with reserved without previousRevision
  assert.throws(() => validateReleaseRecordHistory([uploading]), {
    message: 'Release history must start with its original reservation.',
  })
  assert.throws(() => validateReleaseRecordHistory([withDispatch]), {
    message: 'Release history must start with its original reservation.',
  })
})
