import crypto from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import {
  hasValidNpmPublishRetries,
  hasValidNpmScanRerun,
} from './retry-state.mts'
import type { NpmPublishRetryOperation } from './retry-state.mts'

export interface NpmPublishRetryState {
  attempts: number
  nextRetryAt: number
  lastCode: string
  state: 'pending' | 'blocked' | 'exhausted'
}

export interface NpmPublishCompletedStage {
  name: string
  version: string
  stageId: string
  stageSha1: string
  stageSha512: string
  sourceSha: string
}

export interface NpmPublishJournal {
  schemaVersion: 1
  repository: string
  taskName: string
  coordinatorId: string
  specHash: string
  ref: string
  baselineRunIds: number[]
  dispatchRunId?: number | undefined
  publishSourceRunAttempt?: number | undefined
  targetVersion?: string | undefined
  packageName?: string | undefined
  distTag: string
  stageId?: string | undefined
  stageSha1?: string | undefined
  stageSha512?: string | undefined
  sourceSha?: string | undefined
  scanRunId?: number | undefined
  scanRunAttempt?: number | undefined
  scanCoordinatorId?: string | undefined
  scanSpecHash?: string | undefined
  scanRerunCount?: number | undefined
  scanRerunIntent?:
    | {
        runId: number
        fromAttempt: number
        requestedAt: number
        headSha: string
      }
    | undefined
  scanBaselineRunIds?: number[] | undefined
  scanPublishRunId?: number | undefined
  scanPolicyAlertCount?: number | undefined
  approved?: boolean | undefined
  published?: boolean | undefined
  pendingPullRequest?: string | undefined
  coverageToolingRef?: string | undefined
  resumePublish?: boolean | undefined
  retries?:
    | Partial<Record<NpmPublishRetryOperation, NpmPublishRetryState>>
    | undefined
  completedStages?: NpmPublishCompletedStage[] | undefined
}

function validPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

interface ValidJournalIdentity extends Record<string, unknown> {
  coordinatorId: string
  distTag: string
  ref: string
  repository: string
  schemaVersion: 1
  specHash: string
  taskName: string
}

function hasValidJournalIdentity(
  journal: Record<string, unknown>,
): journal is ValidJournalIdentity {
  return (
    journal['schemaVersion'] === 1 &&
    typeof journal['repository'] === 'string' &&
    /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(
      journal['repository'],
    ) &&
    typeof journal['taskName'] === 'string' &&
    journal['taskName'] !== '' &&
    typeof journal['coordinatorId'] === 'string' &&
    /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
      journal['coordinatorId'],
    ) &&
    typeof journal['specHash'] === 'string' &&
    /^[a-f\d]{64}$/iu.test(journal['specHash']) &&
    typeof journal['ref'] === 'string' &&
    journal['ref'] !== '' &&
    typeof journal['distTag'] === 'string' &&
    journal['distTag'] !== ''
  )
}

function hasValidJournalRunLists(
  baselineRunIds: unknown,
  scanBaselineRunIds: unknown,
): boolean {
  return (
    Array.isArray(baselineRunIds) &&
    baselineRunIds.every(validPositiveId) &&
    (scanBaselineRunIds === undefined ||
      (Array.isArray(scanBaselineRunIds) &&
        scanBaselineRunIds.every(validPositiveId)))
  )
}

function hasValidJournalOptionalFields(
  journal: Record<string, unknown>,
): boolean {
  const optionalStrings = [
    journal['targetVersion'],
    journal['packageName'],
    journal['stageId'],
    journal['stageSha1'],
    journal['stageSha512'],
    journal['sourceSha'],
    journal['scanCoordinatorId'],
    journal['scanSpecHash'],
    journal['coverageToolingRef'],
  ]
  const optionalIds = [
    journal['dispatchRunId'],
    journal['publishSourceRunAttempt'],
    journal['scanRunId'],
    journal['scanRunAttempt'],
    journal['scanPublishRunId'],
  ]
  return (
    optionalStrings.every(
      value => value === undefined || typeof value === 'string',
    ) &&
    optionalIds.every(value => value === undefined || validPositiveId(value)) &&
    (journal['scanCoordinatorId'] === undefined ||
      /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
        String(journal['scanCoordinatorId']),
      )) &&
    (journal['scanSpecHash'] === undefined ||
      /^[a-f\d]{64}$/iu.test(String(journal['scanSpecHash'])))
  )
}

function hasValidJournalEvidence(journal: Record<string, unknown>): boolean {
  return (
    hasValidJournalFlags(journal) &&
    hasValidJournalDigests(journal) &&
    hasValidJournalStage(journal) &&
    hasValidJournalApproval(journal) &&
    hasValidCompletedStages(journal['completedStages'])
  )
}

function hasValidCompletedStages(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(stage => {
        if (!isPlainObject(stage)) {
          return false
        }
        return (
          typeof stage['name'] === 'string' &&
          typeof stage['version'] === 'string' &&
          TARGET_VERSION_PATTERN.test(stage['version']) &&
          typeof stage['stageId'] === 'string' &&
          /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
            stage['stageId'],
          ) &&
          typeof stage['stageSha1'] === 'string' &&
          /^[a-f\d]{40}$/iu.test(stage['stageSha1']) &&
          typeof stage['stageSha512'] === 'string' &&
          /^[A-Za-z\d+/]{86}==$/u.test(stage['stageSha512']) &&
          typeof stage['sourceSha'] === 'string' &&
          /^[a-f\d]{40}$/iu.test(stage['sourceSha'])
        )
      }))
  )
}

function hasValidJournalFlags(journal: Record<string, unknown>): boolean {
  return (
    (journal['approved'] === undefined ||
      typeof journal['approved'] === 'boolean') &&
    (journal['published'] === undefined ||
      typeof journal['published'] === 'boolean') &&
    (journal['pendingPullRequest'] === undefined ||
      (typeof journal['pendingPullRequest'] === 'string' &&
        /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d*$/iu.test(
          journal['pendingPullRequest'],
        ))) &&
    (journal['resumePublish'] === undefined ||
      typeof journal['resumePublish'] === 'boolean')
  )
}

function hasValidJournalDigests(journal: Record<string, unknown>): boolean {
  return (
    (typeof journal['stageSha1'] !== 'string' ||
      /^[a-f\d]{40}$/iu.test(journal['stageSha1'])) &&
    (typeof journal['stageSha512'] !== 'string' ||
      /^[A-Za-z\d+/]+={0,2}$/u.test(journal['stageSha512'])) &&
    (typeof journal['sourceSha'] !== 'string' ||
      /^[a-f\d]{40}$/iu.test(journal['sourceSha']))
  )
}

function hasValidJournalStage(journal: Record<string, unknown>): boolean {
  return (
    (typeof journal['stageId'] !== 'string' ||
      /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
        journal['stageId'],
      )) &&
    (typeof journal['targetVersion'] !== 'string' ||
      TARGET_VERSION_PATTERN.test(journal['targetVersion']))
  )
}

function hasValidJournalApproval(journal: Record<string, unknown>): boolean {
  return (
    (journal['approved'] !== true || hasApprovedStageEvidence(journal)) &&
    (journal['published'] !== true || journal['approved'] === true)
  )
}

function hasApprovedStageEvidence(journal: Record<string, unknown>): boolean {
  return (
    typeof journal['stageId'] === 'string' &&
    typeof journal['stageSha1'] === 'string' &&
    typeof journal['stageSha512'] === 'string' &&
    typeof journal['sourceSha'] === 'string'
  )
}

// Matches numeric semver with an optional prerelease suffix.
const TARGET_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u

export function parseNpmPublishJournal(
  value: unknown,
): NpmPublishJournal | undefined {
  if (!isPlainObject(value)) {
    return undefined
  }
  const journal = value
  const baselineRunIds = journal['baselineRunIds']
  const scanBaselineRunIds = journal['scanBaselineRunIds']
  const retries = journal['retries']
  if (
    !hasValidJournalIdentity(journal) ||
    !hasValidJournalRunLists(baselineRunIds, scanBaselineRunIds) ||
    !hasValidJournalOptionalFields(journal) ||
    !hasValidJournalEvidence(journal) ||
    !hasValidNpmPublishRetries(retries) ||
    !hasValidNpmScanRerun(journal)
  ) {
    return undefined
  }
  if (!Array.isArray(baselineRunIds)) {
    return undefined
  }
  const normalizedBaseline = baselineRunIds.filter(validPositiveId)
  const normalizedScanBaseline = Array.isArray(scanBaselineRunIds)
    ? scanBaselineRunIds.filter(validPositiveId)
    : undefined
  return {
    ...journalIdentity(journal, normalizedBaseline),
    ...journalProgress(journal, normalizedScanBaseline),
    ...journalStageFields(journal),
    ...(typeof journal['coverageToolingRef'] === 'string'
      ? { coverageToolingRef: journal['coverageToolingRef'] }
      : {}),
    ...(typeof journal['pendingPullRequest'] === 'string'
      ? { pendingPullRequest: journal['pendingPullRequest'] }
      : {}),
    ...(journal['resumePublish'] === true ? { resumePublish: true } : {}),
    ...(retries === undefined ? {} : { retries }),
    ...npmJournalRerunFields(journal),
    ...(Array.isArray(journal['completedStages'])
      ? {
          completedStages: journal[
            'completedStages'
          ] as NpmPublishCompletedStage[],
        }
      : {}),
  }
}

export function npmJournalRerunFields(
  journal: Record<string, unknown>,
): Pick<NpmPublishJournal, 'scanRerunCount' | 'scanRerunIntent'> {
  return {
    ...(journal['scanRerunCount'] === undefined
      ? {}
      : {
          scanRerunCount: journal[
            'scanRerunCount'
          ] as NpmPublishJournal['scanRerunCount'],
        }),
    ...(journal['scanRerunIntent'] === undefined
      ? {}
      : {
          scanRerunIntent: journal[
            'scanRerunIntent'
          ] as NpmPublishJournal['scanRerunIntent'],
        }),
  }
}

function journalIdentity(
  journal: ValidJournalIdentity,
  baselineRunIds: number[],
): Pick<
  NpmPublishJournal,
  | 'approved'
  | 'baselineRunIds'
  | 'coordinatorId'
  | 'distTag'
  | 'published'
  | 'ref'
  | 'repository'
  | 'schemaVersion'
  | 'specHash'
  | 'taskName'
> {
  return {
    approved: journal['approved'] === true,
    baselineRunIds,
    coordinatorId: journal['coordinatorId'],
    distTag: journal['distTag'],
    published: journal['published'] === true,
    ref: journal['ref'],
    repository: journal['repository'],
    schemaVersion: 1,
    specHash: journal['specHash'],
    taskName: journal['taskName'],
  }
}

function journalProgress(
  journal: Record<string, unknown>,
  scanBaselineRunIds: number[] | undefined,
): Pick<
  NpmPublishJournal,
  | 'dispatchRunId'
  | 'publishSourceRunAttempt'
  | 'scanBaselineRunIds'
  | 'scanCoordinatorId'
  | 'scanPolicyAlertCount'
  | 'scanPublishRunId'
  | 'scanRunAttempt'
  | 'scanRunId'
  | 'scanSpecHash'
> {
  return {
    dispatchRunId: optionalPositiveId(journal['dispatchRunId']),
    publishSourceRunAttempt: optionalPositiveId(
      journal['publishSourceRunAttempt'],
    ),
    scanBaselineRunIds,
    scanCoordinatorId: optionalString(journal['scanCoordinatorId']),
    scanPolicyAlertCount: optionalNumber(journal['scanPolicyAlertCount']),
    scanPublishRunId: optionalPositiveId(journal['scanPublishRunId']),
    scanRunAttempt: optionalPositiveId(journal['scanRunAttempt']),
    scanRunId: optionalPositiveId(journal['scanRunId']),
    scanSpecHash: optionalString(journal['scanSpecHash']),
  }
}

function journalStageFields(
  journal: Record<string, unknown>,
): Pick<
  NpmPublishJournal,
  | 'packageName'
  | 'sourceSha'
  | 'stageId'
  | 'stageSha1'
  | 'stageSha512'
  | 'targetVersion'
> {
  return {
    packageName: optionalString(journal['packageName']),
    sourceSha: optionalString(journal['sourceSha']),
    stageId: optionalString(journal['stageId']),
    stageSha1: optionalString(journal['stageSha1']),
    stageSha512: optionalString(journal['stageSha512']),
    targetVersion: optionalString(journal['targetVersion']),
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function optionalPositiveId(value: unknown): number | undefined {
  return validPositiveId(value) ? value : undefined
}

export function npmPublishJournalPath(cwd: string): string {
  return path.join(cwd, '.cache', 'keel', 'npm-publish', 'journal.json')
}

export function npmPublishLockPath(cwd: string): string {
  return path.join(cwd, '.cache', 'keel', 'npm-publish', 'journal.lock')
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

export function readNpmPublishJournal(
  cwd: string,
): NpmPublishJournal | undefined {
  try {
    const parsed = parseNpmPublishJournal(
      JSON.parse(readFileSync(npmPublishJournalPath(cwd), 'utf8')),
    )
    if (!parsed) {
      throw new Error(
        'Npm publish journal is malformed; refusing to dispatch again.',
      )
    }
    return parsed
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export function writeNpmPublishJournal(
  cwd: string,
  journal: NpmPublishJournal,
): void {
  if (!parseNpmPublishJournal(journal)) {
    throw new Error('Refusing to persist a malformed npm publish journal.')
  }
  const file = npmPublishJournalPath(cwd)
  const directory = path.dirname(file)
  mkdirSync(directory, { recursive: true })
  const temporary = path.join(directory, `journal.${crypto.randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, `${JSON.stringify(journal, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    })
    renameSync(temporary, file)
  } finally {
    safeDeleteSync(temporary)
  }
}

export function archiveCompletedNpmPublishJournal(
  cwd: string,
  journal: NpmPublishJournal,
): string {
  if (journal.published !== true) {
    throw new Error('Refusing to archive an unfinished npm publish journal.')
  }
  const file = npmPublishJournalPath(cwd)
  const archiveDirectory = path.join(path.dirname(file), 'completed')
  const archivePath = path.join(
    archiveDirectory,
    `${journal.coordinatorId}.json`,
  )
  if (!existsSync(file)) {
    throw new Error('Completed npm publish journal disappeared before archive.')
  }
  if (existsSync(archivePath)) {
    throw new Error(
      `Completed npm publish journal archive already exists: ${archivePath}.`,
    )
  }
  mkdirSync(archiveDirectory, { recursive: true })
  renameSync(file, archivePath)
  return archivePath
}

export async function withNpmPublishLock<T>(
  cwd: string,
  operation: () => Promise<T>,
): Promise<T> {
  const lock = npmPublishLockPath(cwd)
  mkdirSync(path.dirname(lock), { recursive: true })
  let descriptor: number
  try {
    descriptor = openSync(lock, 'wx', 0o600)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      throw error
    }
    const owner = Number(readFileSync(lock, 'utf8').trim())
    if (!Number.isSafeInteger(owner) || owner <= 0) {
      throw Object.assign(
        new Error(
          'Npm publish lock is malformed; refusing concurrent continuation.',
        ),
        { code: 'NPM_PUBLISH_LOCK_MALFORMED' },
      )
    }
    try {
      process.kill(owner, 0)
      throw Object.assign(
        new Error(
          'Another npm publish coordinator is active in this checkout.',
        ),
        { code: 'NPM_PUBLISH_LOCK_BUSY' },
      )
    } catch (ownerError) {
      if (errorCode(ownerError) !== 'ESRCH') {
        throw ownerError
      }
    }
    safeDeleteSync(lock)
    descriptor = openSync(lock, 'wx', 0o600)
  }
  writeFileSync(descriptor, `${process.pid}\n`)
  try {
    return await operation()
  } finally {
    closeSync(descriptor)
    safeDeleteSync(lock)
  }
}
