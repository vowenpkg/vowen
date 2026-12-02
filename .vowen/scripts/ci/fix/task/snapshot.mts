import { isCiFixControlSnapshot } from '../control.mts'
import type { CiFixControlSnapshot } from '../control.mts'
import type { CiFixTaskState } from './state.mts'
import {
  createCiFixSnapshotError as invalidSnapshot,
  getCiFixSnapshotArrayEntry,
  parseCiFixSnapshotArray as parseLimitedArray,
  parseCiFixSnapshotGitSha as gitSha,
  parseCiFixSnapshotNonnegativeInteger as nonnegativeInteger,
  parseCiFixSnapshotPositiveInteger as positiveInteger,
  parseCiFixSnapshotSha256Digest as sha256Digest,
  parseCiFixSnapshotString as boundedString,
  readCiFixSnapshotRecord as readPlainRecord,
  requireCiFixSnapshotKeys as requireKeys,
  requireCiFixSnapshotTaskReference as requireTaskReference,
} from './snapshot/value.mts'

export interface CiFixReservation {
  readonly reservationId: string
  readonly taskId: string
  readonly generation: number
  readonly workerSlots: number
  readonly costUsdMicros: number
}

export interface CiFixOutboxEntry {
  readonly operationId: string
  readonly requestDigest: string
  readonly taskId: string
  readonly generation: number
  readonly workflowId: number
  readonly workflowRef: string
  readonly status: 'pending' | 'unknown' | 'accepted'
  readonly runId?: number | undefined
  readonly runAttempt?: number | undefined
}

export interface CiFixAppliedOperation {
  readonly operationId: string
  readonly requestDigest: string
  readonly appliedRevision: number
}

export interface CiFixAggregateSnapshot {
  readonly schemaVersion: 1
  readonly revision: number
  readonly control: CiFixControlSnapshot
  readonly tasks: CiFixTaskState[]
  readonly reservations: CiFixReservation[]
  readonly outbox: CiFixOutboxEntry[]
  readonly operations: CiFixAppliedOperation[]
}

const MAX_SNAPSHOT_BYTES = 256 * 1024

export function parseCiFixAggregateSnapshot(
  value: unknown,
): CiFixAggregateSnapshot {
  try {
    const snapshot = parseAggregate(value)
    const serialized = JSON.stringify(snapshot)
    if (
      typeof serialized !== 'string' ||
      new TextEncoder().encode(serialized).length > MAX_SNAPSHOT_BYTES
    ) {
      throw invalidSnapshot(
        'snapshot',
        'serialized value exceeds 256 KiB',
        'at most 256 KiB',
      )
    }
    return snapshot
  } catch (error) {
    if (error instanceof TypeError) {
      throw error
    }
    throw invalidSnapshot(
      'input',
      'unreadable value',
      'a plain JSON-compatible snapshot',
    )
  }
}

function parseAggregate(value: unknown): CiFixAggregateSnapshot {
  const record = readPlainRecord(value, 'snapshot')
  requireKeys(
    record,
    [
      'schemaVersion',
      'revision',
      'control',
      'tasks',
      'reservations',
      'outbox',
      'operations',
    ],
    'snapshot',
  )
  if (record['schemaVersion'] !== 1) {
    throw invalidSnapshot('schemaVersion', 'unsupported version', '1')
  }
  const revision = positiveInteger(record['revision'], 'revision')
  const control = parseControl(record['control'])
  const tasks = parseLimitedArray(record['tasks'], 128, 'tasks', parseTask)
  const reservations = parseLimitedArray(
    record['reservations'],
    128,
    'reservations',
    parseReservation,
  )
  const outbox = parseLimitedArray(
    record['outbox'],
    128,
    'outbox',
    parseOutboxEntry,
  )
  const operations = parseLimitedArray(
    record['operations'],
    256,
    'operations',
    parseAppliedOperation,
  )
  validateReferences(tasks, reservations, outbox, operations, revision)
  return {
    schemaVersion: 1,
    revision,
    control,
    tasks,
    reservations,
    outbox,
    operations,
  }
}

function parseControl(value: unknown): CiFixControlSnapshot {
  const record = readPlainRecord(value, 'control')
  requireKeys(
    record,
    ['mode', 'epoch', 'policyRevision', 'actor', 'updatedAtMs'],
    'control',
  )
  if (!isCiFixControlSnapshot(record)) {
    throw invalidSnapshot(
      'control',
      'invalid fields',
      'a complete control snapshot',
    )
  }
  return {
    mode: record['mode'],
    epoch: record['epoch'],
    policyRevision: boundedString(
      record['policyRevision'],
      'control.policyRevision',
    ),
    actor: boundedString(record['actor'], 'control.actor'),
    updatedAtMs: nonnegativeInteger(
      record['updatedAtMs'],
      'control.updatedAtMs',
    ),
  }
}

function parseTask(value: unknown): CiFixTaskState {
  const record = readPlainRecord(value, 'task')
  const identity = parseIdentity(record['identity'])
  const lease = parseLease(record['lease'])
  const status = record['status']
  if (status === 'queued') {
    requireKeys(record, ['status', 'identity', 'lease'], 'task')
    return { status, identity, lease }
  }
  const operationId = boundedString(record['operationId'], 'task.operationId')
  if (status === 'dispatching') {
    requireKeys(
      record,
      ['status', 'identity', 'lease', 'operationId', 'outcomeUnknown'],
      'task',
    )
    if (typeof record['outcomeUnknown'] !== 'boolean') {
      throw invalidSnapshot('task.outcomeUnknown', 'not a boolean', 'a boolean')
    }
    return {
      status,
      identity,
      lease,
      operationId,
      outcomeUnknown: record['outcomeUnknown'],
    }
  }
  if (status === 'running' || status === 'waiting') {
    requireKeys(
      record,
      [
        'status',
        'identity',
        'lease',
        'operationId',
        'workflowRunId',
        'workflowAttempt',
      ],
      'task',
    )
    return {
      status,
      identity,
      lease,
      operationId,
      workflowRunId: positiveInteger(
        record['workflowRunId'],
        'task.workflowRunId',
      ),
      workflowAttempt: positiveInteger(
        record['workflowAttempt'],
        'task.workflowAttempt',
      ),
    }
  }
  if (status === 'failed' || status === 'succeeded') {
    requireKeys(
      record,
      [
        'status',
        'identity',
        'lease',
        'operationId',
        'workflowRunId',
        'workflowAttempt',
        'artifactDigest',
      ],
      'task',
    )
    return {
      status,
      identity,
      lease,
      operationId,
      workflowRunId: positiveInteger(
        record['workflowRunId'],
        'task.workflowRunId',
      ),
      workflowAttempt: positiveInteger(
        record['workflowAttempt'],
        'task.workflowAttempt',
      ),
      artifactDigest: sha256Digest(
        record['artifactDigest'],
        'task.artifactDigest',
      ),
    }
  }
  throw invalidSnapshot(
    'task.status',
    'unknown status',
    'a supported task status',
  )
}

function parseIdentity(value: unknown): CiFixTaskState['identity'] {
  const record = readPlainRecord(value, 'task.identity')
  requireKeys(
    record,
    [
      'repository',
      'taskId',
      'generation',
      'baseSha',
      'headSha',
      'policyRevision',
      'controlEpoch',
    ],
    'task.identity',
  )
  return {
    repository: boundedString(record['repository'], 'task.identity.repository'),
    taskId: boundedString(record['taskId'], 'task.identity.taskId'),
    generation: positiveInteger(
      record['generation'],
      'task.identity.generation',
    ),
    baseSha: gitSha(record['baseSha'], 'task.identity.baseSha'),
    headSha: gitSha(record['headSha'], 'task.identity.headSha'),
    policyRevision: boundedString(
      record['policyRevision'],
      'task.identity.policyRevision',
    ),
    controlEpoch: positiveInteger(
      record['controlEpoch'],
      'task.identity.controlEpoch',
    ),
  }
}

function parseLease(value: unknown): CiFixTaskState['lease'] {
  const record = readPlainRecord(value, 'task.lease')
  requireKeys(record, ['owner', 'token', 'expiresAtMs'], 'task.lease')
  return {
    owner: boundedString(record['owner'], 'task.lease.owner'),
    token: boundedString(record['token'], 'task.lease.token'),
    expiresAtMs: nonnegativeInteger(
      record['expiresAtMs'],
      'task.lease.expiresAtMs',
    ),
  }
}

function parseReservation(value: unknown): CiFixReservation {
  const record = readPlainRecord(value, 'reservation')
  requireKeys(
    record,
    ['reservationId', 'taskId', 'generation', 'workerSlots', 'costUsdMicros'],
    'reservation',
  )
  return {
    reservationId: boundedString(
      record['reservationId'],
      'reservation.reservationId',
    ),
    taskId: boundedString(record['taskId'], 'reservation.taskId'),
    generation: positiveInteger(record['generation'], 'reservation.generation'),
    workerSlots: positiveInteger(
      record['workerSlots'],
      'reservation.workerSlots',
    ),
    costUsdMicros: nonnegativeInteger(
      record['costUsdMicros'],
      'reservation.costUsdMicros',
    ),
  }
}

function parseOutboxEntry(value: unknown): CiFixOutboxEntry {
  const record = readPlainRecord(value, 'outbox entry')
  const status = record['status']
  const baseKeys = [
    'operationId',
    'requestDigest',
    'taskId',
    'generation',
    'workflowId',
    'workflowRef',
    'status',
  ]
  if (status === 'accepted') {
    requireKeys(record, [...baseKeys, 'runId', 'runAttempt'], 'outbox entry')
  } else if (status === 'pending' || status === 'unknown') {
    requireKeys(record, baseKeys, 'outbox entry')
  } else {
    throw invalidSnapshot(
      'outbox.status',
      'unknown status',
      'pending, unknown, or accepted',
    )
  }
  const base = {
    operationId: boundedString(record['operationId'], 'outbox.operationId'),
    requestDigest: sha256Digest(
      record['requestDigest'],
      'outbox.requestDigest',
    ),
    taskId: boundedString(record['taskId'], 'outbox.taskId'),
    generation: positiveInteger(record['generation'], 'outbox.generation'),
    workflowId: positiveInteger(record['workflowId'], 'outbox.workflowId'),
    workflowRef: boundedString(record['workflowRef'], 'outbox.workflowRef'),
    status,
  }
  if (status === 'accepted') {
    return {
      ...base,
      status,
      runId: positiveInteger(record['runId'], 'outbox.runId'),
      runAttempt: positiveInteger(record['runAttempt'], 'outbox.runAttempt'),
    }
  }
  return { ...base, status }
}

function parseAppliedOperation(value: unknown): CiFixAppliedOperation {
  const record = readPlainRecord(value, 'applied operation')
  requireKeys(
    record,
    ['operationId', 'requestDigest', 'appliedRevision'],
    'applied operation',
  )
  return {
    operationId: boundedString(record['operationId'], 'operation.operationId'),
    requestDigest: sha256Digest(
      record['requestDigest'],
      'operation.requestDigest',
    ),
    appliedRevision: positiveInteger(
      record['appliedRevision'],
      'operation.appliedRevision',
    ),
  }
}

function validateReferences(
  tasks: CiFixTaskState[],
  reservations: CiFixReservation[],
  outbox: CiFixOutboxEntry[],
  operations: CiFixAppliedOperation[],
  revision: number,
): void {
  const taskIds = new Set<string>()
  for (let index = 0, { length } = tasks; index < length; index += 1) {
    const task = getCiFixSnapshotArrayEntry(tasks, index, 'tasks')
    if (taskIds.has(task.identity.taskId)) {
      throw invalidSnapshot('tasks', 'duplicate taskId', 'unique task IDs')
    }
    taskIds.add(task.identity.taskId)
  }
  const reservationIds = new Set<string>()
  for (let index = 0, { length } = reservations; index < length; index += 1) {
    const reservation = getCiFixSnapshotArrayEntry(
      reservations,
      index,
      'reservations',
    )
    if (reservationIds.has(reservation.reservationId)) {
      throw invalidSnapshot(
        'reservations',
        'duplicate reservationId',
        'unique reservation IDs',
      )
    }
    reservationIds.add(reservation.reservationId)
    requireTaskReference(
      tasks,
      reservation.taskId,
      reservation.generation,
      'reservation',
    )
  }
  const outboxIds = new Set<string>()
  const outboxDigests = new Map<string, string>()
  for (let index = 0, { length } = outbox; index < length; index += 1) {
    const entry = getCiFixSnapshotArrayEntry(outbox, index, 'outbox')
    if (outboxIds.has(entry.operationId)) {
      throw invalidSnapshot(
        'outbox',
        'duplicate operationId',
        'unique outbox operation IDs',
      )
    }
    outboxIds.add(entry.operationId)
    outboxDigests.set(entry.operationId, entry.requestDigest)
    requireTaskReference(tasks, entry.taskId, entry.generation, 'outbox entry')
  }
  const operationIds = new Set<string>()
  for (let index = 0, { length } = operations; index < length; index += 1) {
    const operation = getCiFixSnapshotArrayEntry(
      operations,
      index,
      'operations',
    )
    if (operationIds.has(operation.operationId)) {
      throw invalidSnapshot(
        'operations',
        'duplicate operationId',
        'unique applied operation IDs',
      )
    }
    operationIds.add(operation.operationId)
    if (operation.appliedRevision > revision) {
      throw invalidSnapshot(
        'operation.appliedRevision',
        'greater than snapshot revision',
        'at most snapshot revision',
      )
    }
    const outboxDigest = outboxDigests.get(operation.operationId)
    if (
      outboxDigest !== undefined &&
      outboxDigest !== operation.requestDigest
    ) {
      throw invalidSnapshot(
        'operations',
        'request digest conflicts with outbox',
        'matching digests for shared operation IDs',
      )
    }
  }
}
