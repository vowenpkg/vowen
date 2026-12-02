import type { NpmStageUploadEvidence } from '../../../../registry/npm/shared.mts'

export const STAGE_ID_RE =
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu
export const SHA_RE = /^[a-f\d]{40}$/iu
export const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u
// Major, minor, patch each allow zero or non-zero without leading zeroes;
// optional -prerelease and +build metadata follow.
export const VERSION_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

export interface NpmStageAnnouncement {
  stageId: string
  name: string
  version: string
}

export interface NpmStageReleaseArtifactIdentity {
  artifactId: number
  runId: number
  runAttempt: number
  qualificationRunAttempt: number
}

export interface NpmStageFollowupStageEvidence extends NpmStageUploadEvidence {
  releaseArtifact?: NpmStageReleaseArtifactIdentity | undefined
}

export interface NpmStageFollowupArtifact {
  schemaVersion: 1
  status: 'uploaded'
  repository: string
  defaultBranch: string
  publishRunId: number
  publishRunAttempt: number
  taskName: string
  sourceSha: string
  stages: NpmStageFollowupStageEvidence[]
}

export const NPM_STAGE_FOLLOWUP_ARTIFACT = 'stage-followup.json'

export function parseStageAnnouncements(logs: string): NpmStageAnnouncement[] {
  const announcements: NpmStageAnnouncement[] = []
  // Skip the log prefix through '+ '; capture optional package scope, version,
  // and the 36-character staged ID.
  const pattern =
    /^.*\+ ((?:@[^\s/]+\/)?[^\s@]+)@([^\s]+) \(staged with id ([a-f\d-]{36})\)/gmu
  for (const match of logs.matchAll(pattern)) {
    const name = match[1]
    const version = match[2]
    const stageId = match[3]
    if (name && stageId && version) {
      announcements.push({ name, stageId, version })
    }
  }
  return announcements
}

export interface NpmStageFollowupContext {
  repository: string
  defaultBranch: string
  publishRunId: number
  publishRunAttempt: number
  taskName: string
  sourceSha: string
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isNpmStageReleaseArtifactIdentity(
  value: unknown,
): value is NpmStageReleaseArtifactIdentity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const identity = value as Record<string, unknown>
  const artifactId = identity['artifactId']
  const runId = identity['runId']
  const runAttempt = identity['runAttempt']
  const qualificationRunAttempt = identity['qualificationRunAttempt']
  return (
    Object.hasOwn(identity, 'artifactId') &&
    Object.hasOwn(identity, 'runId') &&
    Object.hasOwn(identity, 'runAttempt') &&
    Object.hasOwn(identity, 'qualificationRunAttempt') &&
    isPositiveSafeInteger(artifactId) &&
    isPositiveSafeInteger(runId) &&
    isPositiveSafeInteger(runAttempt) &&
    isPositiveSafeInteger(qualificationRunAttempt) &&
    qualificationRunAttempt >= runAttempt
  )
}

export function isNpmStageFollowupContext(
  value: unknown,
): value is NpmStageFollowupContext {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const context = value as Record<string, unknown>
  return (
    typeof context['repository'] === 'string' &&
    /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(
      context['repository'],
    ) &&
    typeof context['defaultBranch'] === 'string' &&
    context['defaultBranch'].trim().length > 0 &&
    typeof context['taskName'] === 'string' &&
    context['taskName'].trim().length > 0 &&
    typeof context['sourceSha'] === 'string' &&
    SHA_RE.test(context['sourceSha']) &&
    isPositiveSafeInteger(context['publishRunId']) &&
    isPositiveSafeInteger(context['publishRunAttempt'])
  )
}

export function isNpmStageUploadEvidence(
  value: unknown,
): value is NpmStageUploadEvidence {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const stage = value as Record<string, unknown>
  return (
    typeof stage['name'] === 'string' &&
    PACKAGE_RE.test(stage['name']) &&
    typeof stage['version'] === 'string' &&
    VERSION_RE.test(stage['version']) &&
    typeof stage['stageId'] === 'string' &&
    STAGE_ID_RE.test(stage['stageId']) &&
    typeof stage['stageSha1'] === 'string' &&
    SHA_RE.test(stage['stageSha1']) &&
    typeof stage['stageSha512'] === 'string' &&
    /^[A-Za-z0-9+/]{86}==$/u.test(stage['stageSha512']) &&
    typeof stage['distTag'] === 'string' &&
    stage['distTag'].trim().length > 0
  )
}

export function isNpmStageFollowupStageEvidence(
  value: unknown,
): value is NpmStageFollowupStageEvidence {
  if (!isNpmStageUploadEvidence(value)) {
    return false
  }
  if (!Object.hasOwn(value, 'releaseArtifact')) {
    return true
  }
  const evidence = value as NpmStageFollowupStageEvidence
  return isNpmStageReleaseArtifactIdentity(evidence.releaseArtifact)
}
