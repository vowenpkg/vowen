import crypto from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { npmPublishJournalPath } from '../journal.mts'
import type { NpmPublishJournal } from '../journal.mts'
import {
  PACKAGE_RE,
  SHA_RE,
  STAGE_ID_RE,
  VERSION_RE,
} from '../stage/followup/identity.mts'

export interface NpmContinuationIdentity {
  repository: string
  sourceSha: string
  packageName: string
  version: string
  stageId: string
  runId: number
  runAttempt: number
  coordinatorId: string
}

export interface NpmContinuationState extends NpmContinuationIdentity {
  schemaVersion: 1
  id: string
  state:
    | 'pending'
    | 'running'
    | 'authentication-required'
    | 'blocked'
    | 'published'
  starts: number
  code?: string | undefined
  notified?: boolean | undefined
}

export const NPM_CONTINUATION_MAX_STARTS = 6

export function npmContinuationId(identity: NpmContinuationIdentity): string {
  return crypto.hash(
    'sha256',
    JSON.stringify([
      identity.repository.toLowerCase(),
      identity.sourceSha,
      identity.packageName,
      identity.version,
      identity.stageId,
    ]),
  )
}

export function npmContinuationPath(cwd: string, id: string): string {
  if (!/^[a-f\d]{64}$/u.test(id))
    throw new Error('Invalid npm continuation ID.')
  return path.join(
    path.dirname(npmPublishJournalPath(cwd)),
    'continuations',
    `${id}.json`,
  )
}

export function parseNpmContinuationState(
  value: unknown,
): NpmContinuationState {
  if (
    !isPlainObject(value) ||
    value['schemaVersion'] !== 1 ||
    typeof value['repository'] !== 'string' ||
    !/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(
      value['repository'],
    ) ||
    typeof value['sourceSha'] !== 'string' ||
    !SHA_RE.test(value['sourceSha']) ||
    typeof value['packageName'] !== 'string' ||
    !PACKAGE_RE.test(value['packageName']) ||
    typeof value['version'] !== 'string' ||
    !VERSION_RE.test(value['version']) ||
    typeof value['stageId'] !== 'string' ||
    !STAGE_ID_RE.test(value['stageId']) ||
    typeof value['coordinatorId'] !== 'string' ||
    !STAGE_ID_RE.test(value['coordinatorId']) ||
    !Number.isSafeInteger(value['runId']) ||
    Number(value['runId']) < 1 ||
    !Number.isSafeInteger(value['runAttempt']) ||
    Number(value['runAttempt']) < 1 ||
    !Number.isSafeInteger(value['starts']) ||
    Number(value['starts']) < 0 ||
    Number(value['starts']) > NPM_CONTINUATION_MAX_STARTS ||
    ![
      'pending',
      'running',
      'authentication-required',
      'blocked',
      'published',
    ].includes(String(value['state'])) ||
    (value['code'] !== undefined &&
      (typeof value['code'] !== 'string' ||
        !/^[A-Z][A-Z0-9_]{0,63}$/u.test(value['code']))) ||
    (value['notified'] !== undefined && typeof value['notified'] !== 'boolean')
  ) {
    throw new Error(
      'Invalid npm continuation state. Where: saved continuation. Wanted a bound stage and saved budget. Fix: inspect the saved publish journal before resuming.',
    )
  }
  const state = value as unknown as NpmContinuationState
  if (state.id !== npmContinuationId(state)) {
    throw new Error(
      'Npm continuation identity changed. Where: saved continuation. Fix: restore the exact saved stage identity before resuming.',
    )
  }
  return state
}

export function readNpmContinuationState(
  cwd: string,
  id: string,
): NpmContinuationState | undefined {
  try {
    return parseNpmContinuationState(
      JSON.parse(readFileSync(npmContinuationPath(cwd, id), 'utf8')),
    )
  } catch (error) {
    if (isPlainObject(error) && error['code'] === 'ENOENT') return undefined
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined
    throw error
  }
}

export function writeNpmContinuationState(
  cwd: string,
  state: NpmContinuationState,
): void {
  parseNpmContinuationState(state)
  const file = npmContinuationPath(cwd, state.id)
  mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${crypto.randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    })
    renameSync(temporary, file)
  } finally {
    safeDeleteSync(temporary)
  }
}

export function assertNpmContinuationJournal(
  state: NpmContinuationState,
  journal: NpmPublishJournal | undefined,
): asserts journal is NpmPublishJournal {
  if (
    !journal ||
    journal.repository.toLowerCase() !== state.repository.toLowerCase() ||
    journal.coordinatorId !== state.coordinatorId ||
    journal.dispatchRunId !== state.runId ||
    journal.publishSourceRunAttempt !== state.runAttempt ||
    journal.sourceSha !== state.sourceSha ||
    journal.packageName !== state.packageName ||
    journal.targetVersion !== state.version ||
    journal.stageId !== state.stageId
  ) {
    throw new Error(
      'Npm continuation differs from its journal. Where: saved stage identity. Fix: inspect the existing stage; do not reserve or upload another version.',
    )
  }
}

export function npmContinuationLogDir(cwd: string, id: string): string {
  return path.join(path.dirname(npmContinuationPath(cwd, id)), id)
}
