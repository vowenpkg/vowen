import { fetchVersionTrustInfo } from '../../registry/npm/registry.mts'
import {
  assertPublishContinuation,
  finalizeNpmPublish,
  publishVerifiedNpmRelease,
  readPublishStageEvidence,
} from './coordinator.mts'
import { readNpmPublishJournal, writeNpmPublishJournal } from './journal.mts'
import { runNpmPublishRetry } from './retry.mts'
import { runCapture } from '../../registry/shared.mts'

export function npmPublishedDigestsMatch(
  published:
    | { shasum?: string | undefined; integrity?: string | undefined }
    | undefined,
  stage: { sha1: string; sha512: string },
): boolean {
  return (
    published?.shasum === stage.sha1 &&
    published.integrity === `sha512-${stage.sha512}`
  )
}

export async function reconcileNpmPublishedFinalization(
  config: Parameters<typeof finalizeNpmPublish>[0],
): Promise<{ value: { kind: 'published' } } | undefined> {
  const deps = config.deps ?? {}
  const journal = readNpmPublishJournal(config.cwd)
  assertPublishContinuation(journal, config.repository, config.runId)
  const publishedResult = {
    __proto__: null,
    value: { __proto__: null, kind: 'published' as const },
  }
  if (journal.published) {
    return publishedResult
  }
  if (
    !journal.sourceSha ||
    !journal.stageSha512 ||
    journal.packageName !== config.packageName ||
    journal.dispatchRunId !== config.runId ||
    journal.approved !== true
  ) {
    return undefined
  }
  const sourceSha = journal.sourceSha
  const stageId = journal.stageId!
  const stageVersion = journal.targetVersion!
  const stageSha1 = journal.stageSha1!
  const stageSha512 = journal.stageSha512
  const evidence = await readPublishStageEvidence(
    config,
    journal,
    deps.capture ?? runCapture,
  )
  if (evidence.kind !== 'stage' || evidence.sourceSha !== sourceSha) {
    return undefined
  }
  const versions = await (deps.fetchVersionTrust ?? fetchVersionTrustInfo)(
    config.packageName,
  )
  const published = versions[stageVersion]
  if (
    !npmPublishedDigestsMatch(published, {
      sha1: stageSha1,
      sha512: stageSha512,
    })
  ) {
    return undefined
  }
  const approvedJournal = {
    ...readNpmPublishJournal(config.cwd)!,
    approved: true,
    publishSourceRunAttempt: evidence.runAttempt,
  }
  writeNpmPublishJournal(config.cwd, approvedJournal)
  await publishVerifiedNpmRelease(
    config,
    {
      journal: approvedJournal,
      stageId,
      stageName: config.packageName,
      stageVersion,
      stageSha1,
      stageSha512,
      sourceSha,
    },
    deps,
  )
  return publishedResult
}

export async function finalizeNpmPublishWithRetry(
  config: Parameters<typeof finalizeNpmPublish>[0],
): ReturnType<typeof finalizeNpmPublish> {
  return await runNpmPublishRetry(
    config.cwd,
    'finalize',
    () => finalizeNpmPublish(config),
    {
      reconcile: () => reconcileNpmPublishedFinalization(config),
    },
  )
}
