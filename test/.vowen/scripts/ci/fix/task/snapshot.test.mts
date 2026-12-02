import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { parseCiFixAggregateSnapshot } from '../../../../../../.vowen/scripts/ci/fix/task/snapshot.mts'

const SHA1 = 'a'.repeat(40)
const SHA256 = 'b'.repeat(64)
const DIGEST_A = `sha256:${'c'.repeat(64)}`
const DIGEST_B = `sha256:${'d'.repeat(64)}`

function makeControl(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'running',
    epoch: 1,
    policyRevision: 'policy-v1',
    actor: 'ci-bot',
    updatedAtMs: 1000,
    ...overrides,
  }
}

function makeIdentity(
  taskId = 'task-1',
  generation = 1,
  overrides: Record<string, unknown> = {},
) {
  return {
    repository: 'owner/repo',
    taskId,
    generation,
    baseSha: SHA1,
    headSha: SHA256,
    policyRevision: 'policy-v1',
    controlEpoch: 1,
    ...overrides,
  }
}

function makeLease(overrides: Record<string, unknown> = {}) {
  return {
    owner: 'worker-1',
    token: 'lease-tok-1',
    expiresAtMs: 5000,
    ...overrides,
  }
}

function makeTask(
  status: string,
  taskId = 'task-1',
  generation = 1,
  extra: Record<string, unknown> = {},
) {
  const base = {
    status,
    identity: makeIdentity(taskId, generation),
    lease: makeLease(),
  }
  if (status === 'queued') {
    return { ...base, ...extra }
  }
  if (status === 'dispatching') {
    return {
      ...base,
      operationId: `op-${taskId}`,
      outcomeUnknown: false,
      ...extra,
    }
  }
  if (status === 'running' || status === 'waiting') {
    return {
      ...base,
      operationId: `op-${taskId}`,
      workflowRunId: 100,
      workflowAttempt: 1,
      ...extra,
    }
  }
  return {
    ...base,
    operationId: `op-${taskId}`,
    workflowRunId: 100,
    workflowAttempt: 1,
    artifactDigest: DIGEST_A,
    ...extra,
  }
}

function makeReservation(
  reservationId = 'res-1',
  taskId = 'task-1',
  generation = 1,
) {
  return {
    reservationId,
    taskId,
    generation,
    workerSlots: 2,
    costUsdMicros: 0,
  }
}

function makeOutbox(
  status: string,
  operationId = 'op-1',
  taskId = 'task-1',
  generation = 1,
  extra: Record<string, unknown> = {},
) {
  const base = {
    operationId,
    requestDigest: DIGEST_A,
    taskId,
    generation,
    workflowId: 12,
    workflowRef: 'ci.yml',
    status,
  }
  if (status === 'accepted') {
    return { ...base, runId: 77, runAttempt: 1, ...extra }
  }
  return { ...base, ...extra }
}

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    revision: 5,
    control: makeControl(),
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
    ...overrides,
  }
}

describe('parseCiFixAggregateSnapshot', () => {
  test('parses a valid aggregate snapshot across all task and outbox variants', () => {
    const input = makeSnapshot({
      tasks: [
        makeTask('queued', 't-queued', 1),
        makeTask('dispatching', 't-dispatch', 2, { outcomeUnknown: true }),
        makeTask('running', 't-running', 1),
        makeTask('waiting', 't-waiting', 1),
        makeTask('failed', 't-failed', 1),
        makeTask('succeeded', 't-succeeded', 1),
      ],
      reservations: [makeReservation('res-1', 't-queued', 1)],
      outbox: [
        makeOutbox('pending', 'op-pending', 't-queued', 1),
        makeOutbox('unknown', 'op-unknown', 't-dispatch', 2),
        makeOutbox('accepted', 'op-accepted', 't-running', 1),
      ],
      operations: [
        {
          operationId: 'op-pending',
          requestDigest: DIGEST_A,
          appliedRevision: 5,
        },
        {
          operationId: 'op-standalone',
          requestDigest: DIGEST_B,
          appliedRevision: 1,
        },
      ],
    })

    const parsed = parseCiFixAggregateSnapshot(input)
    assert.equal(parsed.schemaVersion, 1)
    assert.equal(parsed.revision, 5)
    assert.equal(parsed.control.mode, 'running')
    assert.equal(parsed.tasks.length, 6)
    assert.equal(parsed.reservations.length, 1)
    assert.equal(parsed.outbox.length, 3)
    assert.equal(parsed.operations.length, 2)
    assert.equal(parsed.outbox[2]?.runId, 77)
    assert.equal(parsed.outbox[2]?.runAttempt, 1)
  })

  test('rejects invalid schemaVersion and control snapshots', () => {
    assert.throws(
      () => parseCiFixAggregateSnapshot(makeSnapshot({ schemaVersion: 2 })),
      /unsupported version/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({ control: makeControl({ mode: 'paused' }) }),
        ),
      /Where: control\./,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({ control: makeControl({ policyRevision: '  bad  ' }) }),
        ),
      /control\.policyRevision/,
    )
  })

  test('rejects invalid task variants and fields', () => {
    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [
              makeTask('dispatching', 't-1', 1, { outcomeUnknown: 'yes' }),
            ],
          }),
        ),
      /task\.outcomeUnknown/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [
              {
                status: 'cancelled',
                identity: makeIdentity('t-1', 1),
                lease: makeLease(),
                operationId: 'op-1',
              },
            ],
          }),
        ),
      /task\.status/,
    )
  })

  test('rejects invalid outbox status', () => {
    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            outbox: [makeOutbox('failed', 'op-1', 't-1', 1)],
          }),
        ),
      /outbox\.status/,
    )
  })

  test('validates uniqueness, task references, revisions, and digest consistency', () => {
    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [
              makeTask('queued', 'dup-task', 1),
              makeTask('running', 'dup-task', 2),
            ],
          }),
        ),
      /duplicate taskId/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            reservations: [
              makeReservation('dup-res', 't-1', 1),
              makeReservation('dup-res', 't-1', 1),
            ],
          }),
        ),
      /duplicate reservationId/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            reservations: [makeReservation('res-1', 't-1', 2)],
          }),
        ),
      /Where: reservation\./,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            outbox: [
              makeOutbox('pending', 'dup-op', 't-1', 1),
              makeOutbox('unknown', 'dup-op', 't-1', 1),
            ],
          }),
        ),
      /duplicate operationId/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            outbox: [makeOutbox('pending', 'op-1', 'missing', 1)],
          }),
        ),
      /Where: outbox entry\./,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            operations: [
              {
                operationId: 'dup',
                requestDigest: DIGEST_A,
                appliedRevision: 1,
              },
              {
                operationId: 'dup',
                requestDigest: DIGEST_A,
                appliedRevision: 2,
              },
            ],
          }),
        ),
      /duplicate operationId/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            revision: 3,
            operations: [
              {
                operationId: 'op-1',
                requestDigest: DIGEST_A,
                appliedRevision: 4,
              },
            ],
          }),
        ),
      /greater than snapshot revision/,
    )

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({
            tasks: [makeTask('queued', 't-1', 1)],
            outbox: [makeOutbox('pending', 'op-1', 't-1', 1)],
            operations: [
              {
                operationId: 'op-1',
                requestDigest: DIGEST_B,
                appliedRevision: 2,
              },
            ],
          }),
        ),
      /request digest conflicts with outbox/,
    )
  })

  test('rejects snapshots whose serialized size exceeds 256 KiB', () => {
    const longText = 'x'.repeat(250)
    const tasks = Array.from({ length: 128 }, (_, index) => ({
      status: 'succeeded',
      identity: {
        repository: `${longText}-${index}`,
        taskId: `task-${index}-${'t'.repeat(240)}`,
        generation: 1,
        baseSha: SHA1,
        headSha: SHA256,
        policyRevision: `${longText}-p`,
        controlEpoch: 1,
      },
      lease: {
        owner: `${longText}-o`,
        token: `${longText}-k`,
        expiresAtMs: 5000,
      },
      operationId: `${longText}-op`,
      workflowRunId: 10,
      workflowAttempt: 1,
      artifactDigest: DIGEST_A,
    }))
    const reservations = Array.from({ length: 128 }, (_, index) => ({
      reservationId: `res-${index}-${'r'.repeat(240)}`,
      taskId: `task-${index}-${'t'.repeat(240)}`,
      generation: 1,
      workerSlots: 1,
      costUsdMicros: 100,
    }))
    const outbox = Array.from({ length: 128 }, (_, index) => ({
      operationId: `out-${index}-${'o'.repeat(240)}`,
      requestDigest: DIGEST_A,
      taskId: `task-${index}-${'t'.repeat(240)}`,
      generation: 1,
      workflowId: 1,
      workflowRef: `${longText}-w`,
      status: 'pending',
    }))

    assert.throws(
      () =>
        parseCiFixAggregateSnapshot(
          makeSnapshot({ tasks, reservations, outbox }),
        ),
      /serialized value exceeds 256 KiB/,
    )
  })

  test('wraps non-TypeError exceptions as unreadable snapshot errors', () => {
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new RangeError('trap failure')
        },
      },
    )
    assert.throws(
      () => parseCiFixAggregateSnapshot(proxy),
      (error: unknown) =>
        error instanceof TypeError &&
        error.message.includes('unreadable value'),
    )
  })
})
