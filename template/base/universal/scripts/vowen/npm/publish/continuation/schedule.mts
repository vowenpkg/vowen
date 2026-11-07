import { logger, runCapture } from '../../../registry/shared.mts'
import {
  readPublishStageEvidence,
  assertPublishContinuation,
} from '../coordinator.mts'
import { readNpmPublishJournal, writeNpmPublishJournal } from '../journal.mts'
import { registerNpmContinuationService } from './service.mts'
import {
  assertNpmContinuationJournal,
  npmContinuationId,
  npmContinuationPath,
  npmContinuationLogDir,
  readNpmContinuationState,
  writeNpmContinuationState,
} from './state.mts'
import type { NpmContinuationState } from './state.mts'

export async function scheduleNpmPublishContinuation(config: {
  cwd: string
  repository: string
  packageName: string
  runId: number
  capture?: typeof runCapture | undefined
  register?: typeof registerNpmContinuationService | undefined
}): Promise<
  | { kind: 'scheduled'; id: string }
  | { kind: 'published' }
  | { kind: 'pending-pull-request'; url: string }
> {
  const journal = readNpmPublishJournal(config.cwd)
  assertPublishContinuation(journal, config.repository, config.runId)
  if (journal.published) return { kind: 'published' }
  const evidence = await readPublishStageEvidence(
    config,
    journal,
    config.capture ?? runCapture,
  )
  if (evidence.kind === 'pending-pull-request') {
    writeNpmPublishJournal(config.cwd, {
      ...journal,
      pendingPullRequest: evidence.url,
    })
    return evidence
  }
  const identity = {
    repository: journal.repository,
    sourceSha: evidence.sourceSha,
    packageName: evidence.stage.name,
    version: evidence.stage.version,
    stageId: evidence.stage.stageId,
    runId: config.runId,
    runAttempt: evidence.runAttempt,
    coordinatorId: journal.coordinatorId,
  }
  const id = npmContinuationId(identity)
  const previous = readNpmContinuationState(config.cwd, id)
  if (
    previous &&
    (previous.id !== id ||
      previous.runId !== identity.runId ||
      previous.runAttempt !== identity.runAttempt ||
      previous.coordinatorId !== identity.coordinatorId)
  ) {
    throw new Error(
      'A different npm continuation is saved. Where: saved continuation. Fix: finish the existing stage before starting another release.',
    )
  }
  if (previous?.state === 'blocked') {
    throw new Error(
      `Npm continuation is blocked (${previous.code ?? 'UNKNOWN'}). Where: saved stage ${previous.stageId}. Fix: inspect its scan and saved retry budget before resuming.`,
    )
  }
  const observed = {
    ...journal,
    packageName: identity.packageName,
    sourceSha: identity.sourceSha,
    stageId: identity.stageId,
    targetVersion: identity.version,
    publishSourceRunAttempt: identity.runAttempt,
  }
  const state: NpmContinuationState =
    previous?.state === 'authentication-required'
      ? { ...previous, state: 'pending', code: undefined }
      : (previous ?? {
          ...identity,
          schemaVersion: 1,
          id,
          state: 'pending',
          starts: 0,
        })
  assertNpmContinuationJournal(state, observed)
  writeNpmPublishJournal(config.cwd, observed)
  writeNpmContinuationState(config.cwd, state)
  await (config.register ?? registerNpmContinuationService)(config.cwd, state)
  logger.log(
    `Continuation status: ${npmContinuationPath(config.cwd, id)}. Authentication instructions and progress: ${npmContinuationLogDir(config.cwd, id)}.`,
  )
  return { kind: 'scheduled', id }
}
