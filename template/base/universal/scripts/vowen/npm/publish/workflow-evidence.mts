import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { runCapture } from '../../registry/shared.mts'
import { resolveNpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import { computePublishOrder } from '../../registry/npm/workspace-plan.mts'
import {
  parseNpmPublishSourceEvidence,
  verifyNpmPreparedSourceBinding,
} from '../scan/receipt.mts'
import { readCachedPublishStageEvidence } from './stage-evidence-cache.mts'
import { parseStageAnnouncements } from './stage/followup/identity.mts'

import type { NpmPublishJournal } from './journal.mts'

export interface PublishStageEvidence {
  kind: 'stage'
  runAttempt: number
  sourceSha: string
  stage: { stageId: string; name: string; version: string }
}

export interface PublishStagesEvidence {
  kind: 'stages'
  runAttempt: number
  stages: PublishStageEvidence[]
}

export interface PendingNpmReleasePullRequest {
  kind: 'pending-pull-request'
  url: string
}

interface PublishStageConfig {
  expectedRunAttempt?: number | undefined
  cwd: string
  repository: string
  runId: number
  packageName: string
}

async function verifiedPublishRunAttempt(
  config: Pick<PublishStageConfig, 'cwd' | 'repository' | 'runId'>,
  capture: typeof runCapture,
): Promise<{ attempt: number; headSha: string }> {
  const result = await capture(
    'gh',
    [
      'api',
      `repos/${config.repository}/actions/runs/${config.runId}`,
      '--jq',
      '{id, event, status, conclusion, run_attempt, head_sha}',
    ],
    config.cwd,
  )
  let run: unknown
  try {
    run = JSON.parse(result.stdout)
  } catch {
    throw new Error('Could not verify successful publish workflow attempt.')
  }
  if (result.code !== 0 || !isSuccessfulPublishRun(run, config.runId)) {
    throw new Error(
      'Publish workflow run is not a verified successful attempt.',
    )
  }
  return { attempt: run['run_attempt'], headSha: run['head_sha'] }
}

function isSuccessfulPublishRun(
  run: unknown,
  runId: number,
): run is Record<string, unknown> & { run_attempt: number; head_sha: string } {
  return (
    isPlainObject(run) &&
    run['id'] === runId &&
    run['event'] === 'workflow_dispatch' &&
    run['status'] === 'completed' &&
    run['conclusion'] === 'success' &&
    validPositiveRunId(run['run_attempt']) &&
    typeof run['head_sha'] === 'string' &&
    /^[a-f\d]{40}$/iu.test(run['head_sha'])
  )
}

export async function readPublishStageEvidence(
  config: PublishStageConfig,
  journal: NpmPublishJournal,
  capture: typeof runCapture,
): Promise<PublishStageEvidence | PendingNpmReleasePullRequest> {
  const { attempt: runAttempt, headSha } = await verifiedPublishRunAttempt(
    config,
    capture,
  )
  if (
    config.expectedRunAttempt !== undefined &&
    runAttempt !== config.expectedRunAttempt
  ) {
    throw new Error(
      'Publish run attempt differs from the saved continuation. Where: successful upload run. Fix: review the rerun before resuming the same stage.',
    )
  }
  const cached = readCachedPublishStageEvidence(
    { ...config, runAttempt },
    journal,
  )
  if (cached) {
    return { ...cached, runAttempt }
  }
  const result = await capture(
    'gh',
    [
      'run',
      'view',
      String(config.runId),
      '--attempt',
      String(runAttempt),
      '--log',
    ],
    config.cwd,
  )
  if (result.code !== 0) {
    throw new Error('Could not read the successful publish workflow logs.')
  }
  const announcements = parseStageAnnouncements(result.stdout)
  if (announcements.length === 0) {
    const url = pendingReleasePullRequestUrl(result.stdout, config.repository)
    if (url) {
      return { kind: 'pending-pull-request', url }
    }
  }
  if (announcements.length !== 1) {
    throw new Error(
      `Expected one staged ${config.packageName} package in workflow ${config.runId}; saw ${announcements.length}.`,
    )
  }
  const stage = announcements[0]
  if (!stage) {
    throw new Error('Publish workflow stage identity is incomplete.')
  }
  if (stage.name !== config.packageName) {
    throw new Error(
      `Workflow staged ${stage.name}; expected only ${config.packageName}.`,
    )
  }
  const sourceSha = await sourceShaFromLogs(
    config.repository,
    result.stdout,
    config.cwd,
    stage.version,
    capture,
    headSha,
  )
  if (
    journal.stageId !== undefined &&
    (journal.stageId !== stage.stageId ||
      journal.targetVersion !== stage.version ||
      (journal.sourceSha !== undefined && journal.sourceSha !== sourceSha))
  ) {
    throw new Error('Workflow stage differs from the persisted stage identity.')
  }
  return { kind: 'stage', runAttempt, sourceSha, stage }
}

export async function readPublishStagesEvidence(
  config: PublishStageConfig,
  journal: NpmPublishJournal,
  capture: typeof runCapture,
): Promise<PublishStagesEvidence | PendingNpmReleasePullRequest> {
  const { attempt: runAttempt, headSha } = await verifiedPublishRunAttempt(
    config,
    capture,
  )
  if (
    config.expectedRunAttempt !== undefined &&
    runAttempt !== config.expectedRunAttempt
  ) {
    throw new Error(
      'Publish run attempt differs from the saved continuation. Where: successful upload run. Fix: review the rerun before resuming the same stage.',
    )
  }
  const layout = resolveNpmWorkspaceLayout(config.cwd)
  const publishOrder =
    layout.kind === 'multi' ? computePublishOrder(layout.packages) : undefined
  if (publishOrder?.cycle) {
    throw new Error(
      `Workspace publish dependency cycle: ${publishOrder.cycle.join(', ')}.`,
    )
  }
  const expected =
    layout.kind === 'multi'
      ? new Map(layout.packages.map(pkg => [pkg.name, pkg.version]))
      : new Map([[layout.versionSource.name, layout.versionSource.version]])
  const result = await capture(
    'gh',
    [
      'run',
      'view',
      String(config.runId),
      '--attempt',
      String(runAttempt),
      '--log',
    ],
    config.cwd,
  )
  if (result.code !== 0) {
    throw new Error('Could not read the successful publish workflow logs.')
  }
  const announcements = parseStageAnnouncements(result.stdout)
  if (announcements.length === 0) {
    const url = pendingReleasePullRequestUrl(result.stdout, config.repository)
    if (url) {
      return { kind: 'pending-pull-request', url }
    }
  }
  const observed = new Map<string, (typeof announcements)[number]>()
  for (const announcement of announcements) {
    if (observed.has(announcement.name)) {
      throw new Error(
        `Publish workflow announced ${announcement.name} more than once.`,
      )
    }
    observed.set(announcement.name, announcement)
  }
  if (
    observed.size !== expected.size ||
    [...expected].some(
      ([name, version]) => observed.get(name)?.version !== version,
    )
  ) {
    throw new Error(
      `Publish workflow staged ${[...observed.keys()].toSorted().join(', ') || 'no packages'}; wanted every declared package: ${[...expected.keys()].toSorted().join(', ')}.`,
    )
  }
  const orderedAnnouncements = [...announcements].toSorted((left, right) => {
    const leftIndex =
      publishOrder?.order.findIndex(pkg => pkg.name === left.name) ?? 0
    const rightIndex =
      publishOrder?.order.findIndex(pkg => pkg.name === right.name) ?? 0
    return leftIndex - rightIndex
  })
  const stages: PublishStageEvidence[] = []
  for (const announcement of orderedAnnouncements) {
    const sourceSha = await sourceShaFromLogs(
      config.repository,
      result.stdout,
      config.cwd,
      announcement.version,
      capture,
      headSha,
    )
    const previous = (journal.completedStages ?? []).find(
      stage => stage.name === announcement.name,
    )
    if (
      previous &&
      (previous.stageId !== announcement.stageId ||
        previous.version !== announcement.version ||
        previous.sourceSha !== sourceSha)
    ) {
      throw new Error(
        `Completed stage identity changed for ${announcement.name}@${announcement.version}.`,
      )
    }
    stages.push({
      kind: 'stage',
      runAttempt,
      sourceSha,
      stage: announcement,
    })
  }
  if (
    journal.stageId !== undefined &&
    !stages.some(
      stage =>
        stage.stage.stageId === journal.stageId &&
        stage.stage.name === journal.packageName &&
        stage.stage.version === journal.targetVersion &&
        (journal.sourceSha === undefined ||
          journal.sourceSha === stage.sourceSha),
    )
  ) {
    throw new Error('Workflow stages differ from the persisted active stage.')
  }
  return { kind: 'stages', runAttempt, stages }
}

function pendingReleasePullRequestUrl(
  logs: string,
  repository: string,
): string | undefined {
  const matches = [
    ...logs.matchAll(
      /^.*\[publish:npm\] merge the release reservation PR, then dispatch publish-npm\.yml from the default branch with resume-publish=true: (https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d*)$/gimu,
    ),
  ]
  const url = matches.length === 1 ? matches[0]?.[1] : undefined
  if (!url) {
    return undefined
  }
  const parsed = new URL(url)
  const pathSegments = parsed.pathname.split('/').filter(Boolean)
  return parsed.hostname === 'github.com' &&
    pathSegments.length === 4 &&
    pathSegments[2] === 'pull' &&
    `${pathSegments[0]}/${pathSegments[1]}`.toLowerCase() ===
      repository.toLowerCase()
    ? url
    : undefined
}

async function sourceShaFromLogs(
  repository: string,
  logs: string,
  cwd: string,
  version: string,
  capture: typeof runCapture,
  runHead: string,
): Promise<string> {
  const evidence = parseNpmPublishSourceEvidence({ logs, version })
  let sha = evidence.prefix
  if (evidence.prefix.length !== 40) {
    const commit = await capture(
      'gh',
      ['api', `repos/${repository}/commits/${evidence.prefix}`, '--jq', '.sha'],
      cwd,
    )
    sha = commit.stdout.trim()
    if (
      commit.code !== 0 ||
      !/^[a-f\d]{40}$/iu.test(sha) ||
      !sha.startsWith(evidence.prefix)
    ) {
      throw new Error(
        'Could not resolve the release source commit to its full SHA.',
      )
    }
  }
  if (evidence.kind === 'prepared') {
    const tag = await capture(
      'gh',
      [
        'api',
        `repos/${repository}/git/ref/tags/v${version}`,
        '--jq',
        'if .object.type == "commit" then .object.sha else "" end',
      ],
      cwd,
    )
    const tagSha = tag.stdout.trim()
    verifyNpmPreparedSourceBinding({ runHead, sourceSha: sha })
    if (tag.code !== 0 || !/^[a-f\d]{40}$/iu.test(tagSha) || tagSha !== sha) {
      throw new Error(
        'Prepared release source does not match its immutable version tag.',
      )
    }
  }
  return sha
}

function validPositiveRunId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
