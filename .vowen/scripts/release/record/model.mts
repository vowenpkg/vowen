import crypto from 'node:crypto'
import {
  assertReleaseArtifactProducerSuccessor,
  parseReleaseArtifactProducer,
} from './producer.mts'

export const RELEASE_RECORD_BRANCH = 'vowen-release-ledger'

export interface ReleaseIdentity {
  registry: 'npm'
  name: string
  version: string
  sourceSha: string
}

export interface ReleaseArtifactProducer {
  workflowPath: string
  dispatchId: string
  runId?: number | undefined
  qualificationRunAttempt?: number | undefined
  artifactId?: number | undefined
  runAttempt?: number | undefined
}

export interface ReleaseRecord extends ReleaseIdentity {
  artifactProducer?: ReleaseArtifactProducer | undefined
  schemaVersion: 1
  revision: string
  previousRevision?: string | undefined
  state:
    | 'reserved'
    | 'uploading'
    | 'staged'
    | 'approving'
    | 'published'
    | 'abandoned'
  operation?: string | undefined
  stageId?: string | undefined
  integrity?: string | undefined
  reason?: string | undefined
  updatedAt: string
}

export interface ReleaseTransitionOptions {
  operation?: string | undefined
  stageId?: string | undefined
  integrity?: string | undefined
  reason?: string | undefined
}

export const RELEASE_RECORD_STATES = Object.freeze([
  'abandoned',
  'approving',
  'published',
  'reserved',
  'staged',
  'uploading',
] as const)

export const ALLOWED_RELEASE_RECORD_TRANSITIONS: Readonly<
  Record<ReleaseRecord['state'], ReadonlyArray<ReleaseRecord['state']>>
> = Object.freeze({
  reserved: Object.freeze(['uploading', 'approving', 'abandoned'] as const),
  uploading: Object.freeze(['staged', 'abandoned'] as const),
  staged: Object.freeze(['approving', 'abandoned'] as const),
  approving: Object.freeze(['published'] as const),
  published: Object.freeze([]),
  abandoned: Object.freeze([]),
})

export function releaseRecordPath(
  identity: Pick<ReleaseIdentity, 'registry' | 'name' | 'version'>,
): string {
  const key = JSON.stringify([
    identity.registry,
    identity.name,
    identity.version,
  ])
  return `releases/${crypto.createHash('sha256').update(key).digest('hex')}.json`
}

export function isReleaseRecordState(
  value: unknown,
): value is ReleaseRecord['state'] {
  return (
    typeof value === 'string' &&
    (RELEASE_RECORD_STATES as readonly string[]).includes(value)
  )
}

export function assertReleaseRecordIdentityAndState(
  record: Record<string, unknown>,
): void {
  // GitHub source identities are complete SHA-1 commit object names.
  if (
    record['schemaVersion'] !== 1 ||
    record['registry'] !== 'npm' ||
    typeof record['name'] !== 'string' ||
    !record['name'] ||
    typeof record['version'] !== 'string' ||
    !record['version'] ||
    typeof record['sourceSha'] !== 'string' ||
    !/^[a-f\d]{40}$/u.test(record['sourceSha']) ||
    typeof record['revision'] !== 'string' ||
    !record['revision'] ||
    typeof record['updatedAt'] !== 'string' ||
    !Number.isFinite(Date.parse(record['updatedAt'])) ||
    !isReleaseRecordState(record['state'])
  ) {
    throw new TypeError('Release record identity or state is invalid.')
  }
}

export function assertReleaseRecordOptionalFields(
  record: Record<string, unknown>,
): void {
  if (record['artifactProducer'] !== undefined) {
    parseReleaseArtifactProducer(record['artifactProducer'])
    if (record['previousRevision'] === undefined) {
      throw new TypeError(
        'A producer requires an existing release reservation.',
      )
    }
  }
  for (const key of [
    'operation',
    'stageId',
    'integrity',
    'reason',
    'previousRevision',
  ]) {
    if (
      record[key] !== undefined &&
      (typeof record[key] !== 'string' || !record[key])
    ) {
      throw new TypeError(`Release record ${key} is invalid.`)
    }
  }
  if (
    (record['state'] === 'approving' || record['state'] === 'uploading') &&
    !record['operation']
  ) {
    throw new TypeError(
      'An active release mutation requires its operation identity.',
    )
  }
  assertReleaseRecordStateFields(record)
}

export function assertReleaseRecordStateFields(
  record: Record<string, unknown>,
): void {
  if (
    record['integrity'] !== undefined &&
    !/^sha1-[a-f\d]{40}$/u.test(String(record['integrity']))
  ) {
    throw new TypeError(
      'Release integrity must identify a SHA-1 artifact digest.',
    )
  }
  if (
    ['approving', 'published', 'staged', 'uploading'].includes(
      String(record['state']),
    ) &&
    !record['integrity']
  ) {
    throw new TypeError('Release artifact integrity is required in this state.')
  }
  if (
    ['approving', 'published'].includes(String(record['state'])) &&
    !record['stageId']
  ) {
    throw new TypeError('Release approval requires its exact stage identity.')
  }
  if (record['state'] === 'abandoned' && !record['reason']) {
    throw new TypeError('An abandoned release requires a reason.')
  }
}

export function parseReleaseRecord(value: unknown): ReleaseRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Release record must be an object.')
  }
  const record = value as Record<string, unknown>
  assertReleaseRecordIdentityAndState(record)
  assertReleaseRecordOptionalFields(record)
  return record as unknown as ReleaseRecord
}

export function assertReleaseIdentity(
  record: ReleaseRecord,
  identity: ReleaseIdentity,
): void {
  for (const key of ['registry', 'name', 'version', 'sourceSha'] as const) {
    if (record[key] !== identity[key]) {
      throw new Error(
        `Release record ${key} differs from the reserved identity.`,
      )
    }
  }
  if (record.state === 'abandoned') {
    throw new Error(
      `${identity.name}@${identity.version} is permanently abandoned. Reserve a higher version.`,
    )
  }
}

export function reserveReleaseRecord(identity: ReleaseIdentity): ReleaseRecord {
  return parseReleaseRecord({
    ...identity,
    schemaVersion: 1,
    revision: crypto.randomUUID(),
    state: 'reserved',
    updatedAt: new Date().toISOString(),
  })
}

export function transitionReleaseRecord(
  record: ReleaseRecord,
  state: ReleaseRecord['state'],
  options: ReleaseTransitionOptions = {},
): ReleaseRecord {
  assertReleaseTransitionAllowed(record, state, options)
  assertReleaseTransitionArtifact(record, options)
  return parseReleaseRecord({
    ...record,
    ...options,
    state,
    operation:
      state === 'approving' || state === 'uploading'
        ? crypto.randomUUID()
        : undefined,
    previousRevision: record.revision,
    revision: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
  })
}

export function assertReleaseTransitionAllowed(
  record: ReleaseRecord,
  state: ReleaseRecord['state'],
  config: ReleaseTransitionOptions,
): void {
  if (record.state === 'abandoned' || record.state === 'published') {
    throw new Error(`Release state ${record.state} is terminal.`)
  }
  const active = record.state === 'approving' || record.state === 'uploading'
  if (
    active &&
    state !== 'abandoned' &&
    (!config.operation || config.operation !== record.operation)
  ) {
    throw new Error(
      'Release mutation is in progress or its outcome is unknown. Reconcile its recorded operation before another write.',
    )
  }
  if (state === 'abandoned' && record.state === 'approving') {
    throw new Error(
      'Cannot abandon a release after approval has been authorized.',
    )
  }
  if (!ALLOWED_RELEASE_RECORD_TRANSITIONS[record.state].includes(state)) {
    throw new Error(
      `Release transition ${record.state} to ${state} is not allowed.`,
    )
  }
}

export function assertReleaseTransitionArtifact(
  record: ReleaseRecord,
  config: ReleaseTransitionOptions,
): void {
  if (
    record.integrity &&
    config.integrity &&
    record.integrity !== config.integrity
  ) {
    throw new Error('Release bytes differ from the recorded artifact.')
  }
  if (record.stageId && config.stageId && record.stageId !== config.stageId) {
    throw new Error('Release stage differs from the recorded stage.')
  }
}

export function assertReleaseRecordSuccessor(
  previous: ReleaseRecord,
  record: ReleaseRecord,
): void {
  parseReleaseRecord(record)
  assertReleaseIdentity(previous, record)
  if (
    record.previousRevision !== previous.revision ||
    record.revision === previous.revision
  ) {
    throw new Error('Release history has a broken revision chain.')
  }
  if (assertReleaseArtifactProducerSuccessor(previous, record)) {
    return
  }
  if (
    (previous.integrity !== undefined &&
      previous.integrity !== record.integrity) ||
    (previous.stageId !== undefined && previous.stageId !== record.stageId)
  ) {
    throw new Error('Release history changed its recorded artifact identity.')
  }
  const expected = transitionReleaseRecord(previous, record.state, {
    operation: previous.operation,
    integrity: record.integrity,
    stageId: record.stageId,
    reason: record.reason,
  })
  if (
    expected.integrity !== record.integrity ||
    expected.stageId !== record.stageId
  ) {
    throw new Error('Release history changed its authorized artifact.')
  }
}

export function updateReleaseArtifactProducer(
  record: ReleaseRecord,
  producer: ReleaseArtifactProducer,
): ReleaseRecord {
  const next = parseReleaseRecord({
    ...record,
    artifactProducer: parseReleaseArtifactProducer(producer),
    previousRevision: record.revision,
    revision: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
  })
  assertReleaseRecordSuccessor(record, next)
  return next
}

export function validateReleaseRecordHistory(
  records: readonly ReleaseRecord[],
): ReleaseRecord | undefined {
  const revisions = new Set<string>()
  let previous: ReleaseRecord | undefined
  for (let index = 0, length = records.length; index < length; index += 1) {
    const record = parseReleaseRecord(records[index])
    if (revisions.has(record.revision)) {
      throw new Error(
        'Release history reuses a revision. Publication is blocked.',
      )
    }
    revisions.add(record.revision)
    if (!previous) {
      if (
        record.state !== 'reserved' ||
        record.previousRevision !== undefined
      ) {
        throw new Error(
          'Release history must start with its original reservation.',
        )
      }
    } else {
      assertReleaseRecordSuccessor(previous, record)
    }
    previous = record
  }
  return previous
}
