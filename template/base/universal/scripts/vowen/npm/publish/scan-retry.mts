import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { requestGithubDispatchApi } from '../../registry/github-dispatch.mts'
import { readNpmPublishJournal, writeNpmPublishJournal } from './journal.mts'
import type { NpmPublishJournal } from './journal.mts'
import { NpmPublishRetryError, runNpmPublishRetry } from './retry.mts'
import { isNpmRetryRunId, NPM_SCAN_MAX_RERUNS } from './retry-state.mts'

const SHA_RE = /^[a-f\d]{40}$/u

export interface NpmScanRerunConfig {
  cwd: string
  runId: number
  title: string
  headSha: string
  request?: typeof requestGithubDispatchApi | undefined
  now?: (() => number) | undefined
}

export interface NpmScanRunState {
  attempt: number
  conclusion: unknown
  status: unknown
}

export function readNpmScanRerunJournal(
  config: NpmScanRerunConfig,
): NpmPublishJournal {
  const journal = readNpmPublishJournal(config.cwd)
  if (
    !journal ||
    journal.scanRunId !== config.runId ||
    !isNpmRetryRunId(config.runId) ||
    config.title !== `publish: npm (${journal.scanCoordinatorId})` ||
    !SHA_RE.test(config.headSha) ||
    !hasNpmScanStageIdentity(journal) ||
    !journal.scanSpecHash ||
    journal.approved
  ) {
    throw new NpmPublishRetryError('NPM_SCAN_RERUN_IDENTITY', {
      retryable: false,
    })
  }
  const intent = journal.scanRerunIntent
  if (
    intent &&
    (intent.runId !== config.runId || intent.headSha !== config.headSha)
  ) {
    throw new NpmPublishRetryError('NPM_SCAN_RERUN_INTENT_IDENTITY', {
      retryable: false,
    })
  }
  return journal
}

export async function readVerifiedNpmScanRun(
  config: NpmScanRerunConfig,
  journal: NpmPublishJournal,
): Promise<NpmScanRunState> {
  const request = config.request ?? requestGithubDispatchApi
  const value: unknown = JSON.parse(
    (
      await request(
        `repos/${journal.repository}/actions/runs/${config.runId}`,
        {
          deadlineMs: (config.now ?? Date.now)() + 60_000,
        },
      )
    ).toString('utf8'),
  )
  if (
    !isPlainObject(value) ||
    value['id'] !== config.runId ||
    value['display_title'] !== config.title ||
    value['event'] !== 'workflow_dispatch' ||
    value['head_sha'] !== config.headSha ||
    typeof value['path'] !== 'string' ||
    value['path'].split('@', 1)[0] !== '.github/workflows/publish-npm.yml' ||
    !isPlainObject(value['repository']) ||
    value['repository']['full_name'] !== journal.repository ||
    !isPlainObject(value['head_repository']) ||
    value['head_repository']['full_name'] !== journal.repository ||
    !isNpmRetryRunId(value['run_attempt'])
  ) {
    throw new NpmPublishRetryError('NPM_SCAN_RERUN_RUN_IDENTITY', {
      retryable: false,
    })
  }
  return {
    attempt: value['run_attempt'],
    conclusion: value['conclusion'],
    status: value['status'],
  }
}

export async function observeNpmScanRerun(
  config: NpmScanRerunConfig,
): Promise<{ value: undefined } | undefined> {
  const journal = readNpmScanRerunJournal(config)
  const intent = journal.scanRerunIntent
  const observed = { __proto__: null, value: undefined }
  if (!intent) {
    return observed
  }
  const run = await readVerifiedNpmScanRun(config, journal)
  if (run.attempt < intent.fromAttempt) {
    throw new NpmPublishRetryError('NPM_SCAN_RERUN_ATTEMPT_REGRESSED', {
      retryable: false,
    })
  }
  if (run.attempt === intent.fromAttempt) {
    return undefined
  }
  writeNpmPublishJournal(config.cwd, {
    ...readNpmScanRerunJournal(config),
    scanRerunIntent: undefined,
  })
  return observed
}

export async function reconcileNpmScanRerun(
  config: NpmScanRerunConfig,
): Promise<void> {
  await runNpmPublishRetry(
    config.cwd,
    'scan-rerun-observe',
    async () => {
      if (!(await observeNpmScanRerun(config))) {
        throw new NpmPublishRetryError('NPM_SCAN_RERUN_NOT_OBSERVED', {
          retryable: true,
        })
      }
    },
    { reconcile: () => observeNpmScanRerun(config) },
  )
}

export async function retryTransientNpmScanRun(
  config: NpmScanRerunConfig,
): Promise<boolean> {
  const journal = readNpmScanRerunJournal(config)
  if (journal.scanRerunIntent) {
    await reconcileNpmScanRerun(config)
    return true
  }
  const run = await runNpmPublishRetry(
    config.cwd,
    'scan-rerun-inspect',
    () => readVerifiedNpmScanRun(config, readNpmScanRerunJournal(config)),
    {
      reconcile: async () => ({
        __proto__: null,
        value: await readVerifiedNpmScanRun(
          config,
          readNpmScanRerunJournal(config),
        ),
      }),
    },
  )
  if (run.status !== 'completed' || run.conclusion === 'success') {
    return true
  }
  if (run.conclusion !== 'startup_failure' && run.conclusion !== 'timed_out') {
    return false
  }
  const current = readNpmScanRerunJournal(config)
  const rerunCount = current.scanRerunCount ?? 0
  if (rerunCount >= NPM_SCAN_MAX_RERUNS) {
    throw new NpmPublishRetryError('NPM_SCAN_RERUN_LIMIT', { retryable: false })
  }
  writeNpmPublishJournal(config.cwd, {
    ...current,
    scanRerunCount: rerunCount + 1,
    scanRerunIntent: {
      fromAttempt: run.attempt,
      headSha: config.headSha,
      requestedAt: (config.now ?? Date.now)(),
      runId: config.runId,
    },
  })
  const request = config.request ?? requestGithubDispatchApi
  try {
    await request(
      `repos/${journal.repository}/actions/runs/${config.runId}/rerun`,
      { method: 'POST' },
    )
  } catch {
    await reconcileNpmScanRerun(config)
    return true
  }
  await reconcileNpmScanRerun(config)
  return true
}

export function hasNpmScanStageIdentity(journal: NpmPublishJournal): boolean {
  return (
    SHA_RE.test(journal.sourceSha ?? '') &&
    Boolean(journal.stageId) &&
    SHA_RE.test(journal.stageSha1 ?? '')
  )
}
