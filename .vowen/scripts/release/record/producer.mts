import { isDeepStrictEqual } from 'node:util'

import { isNpmArtifactWorkflowPath } from '../../npm/publish/artifact/run.mts'
import type { ReleaseArtifactProducer, ReleaseRecord } from './model.mts'

const PRODUCER_FIELDS = [
  'workflowPath',
  'dispatchId',
  'runId',
  'qualificationRunAttempt',
  'artifactId',
  'runAttempt',
] as const

function isPositiveProducerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function hasOnlyProducerFields(fields: Record<string, unknown>): boolean {
  return !Object.keys(fields).some(
    key => !PRODUCER_FIELDS.some(field => field === key),
  )
}

function hasValidProducerCoordinates(fields: Record<string, unknown>): boolean {
  const runId = fields['runId']
  const qualificationRunAttempt = fields['qualificationRunAttempt']
  const artifactId = fields['artifactId']
  const runAttempt = fields['runAttempt']
  if (runId !== undefined && !isPositiveProducerNumber(runId)) {
    return false
  }
  if (!hasProducerSelection(fields)) {
    return true
  }
  if (
    !isPositiveProducerNumber(runId) ||
    !isPositiveProducerNumber(qualificationRunAttempt) ||
    !isPositiveProducerNumber(artifactId) ||
    !isPositiveProducerNumber(runAttempt)
  ) {
    return false
  }
  return qualificationRunAttempt >= runAttempt
}

function hasProducerSelection(fields: Record<string, unknown>): boolean {
  return (
    fields['qualificationRunAttempt'] !== undefined ||
    fields['artifactId'] !== undefined ||
    fields['runAttempt'] !== undefined
  )
}

export function parseReleaseArtifactProducer(
  value: unknown,
): ReleaseArtifactProducer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Release artifact producer must be an object.')
  }
  const fields = value as Record<string, unknown>
  const workflowPath = fields['workflowPath']
  const dispatchId = fields['dispatchId']
  const runId = fields['runId']
  const qualificationRunAttempt = fields['qualificationRunAttempt']
  const artifactId = fields['artifactId']
  const runAttempt = fields['runAttempt']
  const selected = hasProducerSelection(fields)
  if (
    !hasOnlyProducerFields(fields) ||
    !isNpmArtifactWorkflowPath(workflowPath) ||
    typeof dispatchId !== 'string' ||
    !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u.test(
      dispatchId,
    ) ||
    !hasValidProducerCoordinates(fields)
  ) {
    throw new TypeError('Release artifact producer identity is invalid.')
  }
  return {
    workflowPath,
    dispatchId,
    ...(runId === undefined ? {} : { runId: Number(runId) }),
    ...(selected
      ? {
          qualificationRunAttempt: Number(qualificationRunAttempt),
          artifactId: Number(artifactId),
          runAttempt: Number(runAttempt),
        }
      : {}),
  }
}

function releaseRecordWithoutProducer(record: ReleaseRecord): ReleaseRecord {
  return {
    ...record,
    artifactProducer: undefined,
    revision: '',
    previousRevision: undefined,
    updatedAt: '',
  }
}

export function assertReleaseArtifactProducerSuccessor(
  previous: ReleaseRecord,
  record: ReleaseRecord,
): boolean {
  const before = previous.artifactProducer
  const after = record.artifactProducer
  if (previous.state !== 'reserved' || record.state !== 'reserved') {
    if (!isDeepStrictEqual(before, after)) {
      throw new Error('Release state transition changed its artifact producer.')
    }
    return false
  }
  if (
    after === undefined ||
    isDeepStrictEqual(before, after) ||
    !isDeepStrictEqual(
      releaseRecordWithoutProducer(previous),
      releaseRecordWithoutProducer(record),
    )
  ) {
    throw new Error(
      'Reserved release update must only advance its artifact producer.',
    )
  }
  if (before === undefined) {
    if (after.runId !== undefined) {
      throw new Error('Record the producer dispatch intent before its run ID.')
    }
  } else if (
    PRODUCER_FIELDS.some(
      key => before[key] !== undefined && before[key] !== after[key],
    ) ||
    (before.runId === undefined && after.artifactId !== undefined)
  ) {
    throw new Error('Release artifact producer history is not monotonic.')
  }
  return true
}
