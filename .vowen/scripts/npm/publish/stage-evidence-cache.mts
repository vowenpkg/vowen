import type { NpmPublishJournal } from './journal.mts'
import { SHA_RE, STAGE_ID_RE, VERSION_RE } from './stage/followup/identity.mts'

export interface CachedPublishStageEvidence {
  kind: 'stage'
  sourceSha: string
  stage: { stageId: string; name: string; version: string }
}

export function readCachedPublishStageEvidence(
  config: {
    repository: string
    runId: number
    runAttempt: number
    packageName: string
  },
  journal: NpmPublishJournal,
): CachedPublishStageEvidence | undefined {
  const stageId = journal.stageId
  const sourceSha = journal.sourceSha
  const version = journal.targetVersion
  if (
    journal.repository.toLowerCase() !== config.repository.toLowerCase() ||
    journal.dispatchRunId !== config.runId ||
    journal.publishSourceRunAttempt !== config.runAttempt ||
    journal.packageName !== config.packageName ||
    !Number.isSafeInteger(config.runAttempt) ||
    config.runAttempt < 1 ||
    !stageId ||
    !STAGE_ID_RE.test(stageId) ||
    !sourceSha ||
    !SHA_RE.test(sourceSha) ||
    !version ||
    !VERSION_RE.test(version)
  ) {
    return undefined
  }
  return {
    kind: 'stage',
    sourceSha,
    stage: { stageId, name: config.packageName, version },
  }
}

export function cachePublishSourceRunAttempt(
  journal: NpmPublishJournal,
  runAttempt: number,
  evidence: CachedPublishStageEvidence,
): NpmPublishJournal | undefined {
  if (
    !Number.isSafeInteger(runAttempt) ||
    runAttempt < 1 ||
    evidence.kind !== 'stage' ||
    evidence.sourceSha !== journal.sourceSha ||
    evidence.stage.stageId !== journal.stageId ||
    evidence.stage.version !== journal.targetVersion ||
    evidence.stage.name !== journal.packageName
  ) {
    return undefined
  }
  return { ...journal, publishSourceRunAttempt: runAttempt }
}
