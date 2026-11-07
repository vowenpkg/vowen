import crypto from 'node:crypto'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { runCapture } from '../../registry/shared.mts'
import { runNpmApprove } from '../../registry/npm/approve.mts'
import { ensureNpmIdentity } from '../../registry/npm/auth-identity.mts'
import { NpmPublishRetryError } from './retry.mts'
import { watchNpmWorkflowRun } from './workflow-run.mts'
import { resolveNpmPublishContext } from '../../registry/npm/publish-context.mts'
import { listStagedPackages } from '../../registry/npm/shared.mts'
import {
  fetchVersionTrustInfo,
  isAlreadyPublished,
} from '../../registry/npm/registry.mts'
import { verifyNpmPublishedArtifact } from '../../registry/npm/publish-verification.mts'
import { defaultDownloadStagedTarball } from '../../registry/npm/staged.mts'
import { runReleaseStage } from '../../release/pipeline/release-runners/promote.mts'
import {
  authorizeNpmReleaseApproval,
  recordNpmReleasePublished,
} from '../../release/record/npm.mts'
import { hashTarball } from '../../lib/verify-release-hashes.mts'
import type { TarballDigest } from '../../lib/verify-release-hashes.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import {
  archiveCompletedNpmPublishJournal,
  readNpmPublishJournal,
  writeNpmPublishJournal,
} from './journal.mts'
import type { NpmPublishCompletedStage, NpmPublishJournal } from './journal.mts'
import { runWorkflowDispatch } from '../../registry/remote-dispatch.mts'
import type { WorkflowDispatchSpec } from '../../registry/remote-dispatch.mts'
import { cachePublishSourceRunAttempt } from './stage-evidence-cache.mts'
import { readPublishStagesEvidence } from './workflow-evidence.mts'
import type {
  PendingNpmReleasePullRequest,
  PublishStageEvidence,
} from './workflow-evidence.mts'

export { readPublishStageEvidence } from './workflow-evidence.mts'

interface WorkflowRun {
  conclusion?: string | undefined
  databaseId?: number | undefined
  name?: string | undefined
  event?: string | undefined
  headSha?: string | undefined
  status?: string | undefined
}

export interface NpmDispatchCoordinatorDeps {
  capture?: typeof runCapture | undefined
  dispatch?: typeof runWorkflowDispatch | undefined
  wait?: ((ms: number) => Promise<void>) | undefined
}

export interface NpmPublishFinalizeDeps {
  authorizeRelease?: typeof authorizeNpmReleaseApproval | undefined
  recordPublished?: typeof recordNpmReleasePublished | undefined
  fetchVersionTrust?: typeof fetchVersionTrustInfo | undefined
  verifyPublishedArtifact?: typeof verifyNpmPublishedArtifact | undefined
  capture?: typeof runCapture | undefined
  ensureIdentity?: typeof ensureNpmIdentity | undefined
  approve?: typeof runNpmApprove | undefined
  isPublished?: typeof isAlreadyPublished | undefined
  release?: typeof runReleaseStage | undefined
}

function parseRuns(stdout: string): WorkflowRun[] {
  const value: unknown = JSON.parse(stdout)
  if (!Array.isArray(value)) {
    throw new Error('GitHub returned an invalid publish workflow run list.')
  }
  return value.filter((run): run is WorkflowRun => isPlainObject(run))
}

export async function dispatchAndWaitForNpmPublish(config: {
  cwd: string
  repository: string
  taskName: string
  packageName: string
  spec: WorkflowDispatchSpec
  deps?: NpmDispatchCoordinatorDeps | undefined
}): Promise<{ runId: number; headSha: string }> {
  const deps = config.deps ?? {}
  const capture = deps.capture ?? runCapture
  const dispatch = deps.dispatch ?? runWorkflowDispatch
  const wait =
    deps.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  let journal = readNpmPublishJournal(config.cwd)
  if (journal?.published) {
    archiveCompletedNpmPublishJournal(config.cwd, journal)
    journal = undefined
  }
  const context = buildNpmPublishDispatchContext(config, journal)
  if (journal && !publishJournalMatches(journal, config, context)) {
    throw new Error('A different npm publish is journaled in this checkout.')
  }
  if (
    journal?.pendingPullRequest &&
    isNpmPublishResumeSpec({ spec: config.spec })
  ) {
    journal = {
      ...journal,
      baselineRunIds: [
        ...journal.baselineRunIds,
        ...(journal.dispatchRunId ? [journal.dispatchRunId] : []),
      ],
      dispatchRunId: undefined,
      pendingPullRequest: undefined,
      coverageToolingRef: config.spec.inputs['coverage-tooling-ref'],
      ref: context.ref,
      resumePublish: true,
      specHash: context.specHash,
    }
    writeNpmPublishJournal(config.cwd, journal)
  }
  const runId =
    journal?.dispatchRunId ??
    (await resolveNpmPublishRunId({
      capture,
      config,
      context,
      dispatch,
      journal,
      wait,
    }))
  return await watchNpmRun({
    capture,
    cwd: config.cwd,
    runId,
    title: context.title,
    wait,
  })
}

export function buildNpmPublishDispatchContext(
  config: {
    repository: string
    taskName: string
    packageName: string
    spec: WorkflowDispatchSpec
  },
  journal: ReturnType<typeof readNpmPublishJournal>,
): {
  coordinatorId: string
  spec: WorkflowDispatchSpec
  specHash: string
  ref: string
  title: string
} {
  const coordinatorId = journal?.coordinatorId ?? crypto.randomUUID()
  const spec: WorkflowDispatchSpec = {
    ...config.spec,
    inputs: { ...config.spec.inputs, 'coordinator-id': coordinatorId },
  }
  const specHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(spec))
    .digest('hex')
  return {
    coordinatorId,
    spec,
    specHash,
    ref: spec.ref ?? 'default',
    title: `publish: npm (${coordinatorId})`,
  }
}

export function buildNpmPublishIntent(config: {
  baselineRunIds: number[]
  context: ReturnType<typeof buildNpmPublishDispatchContext>
  packageName: string
  repository: string
  taskName: string
}): NpmPublishJournal {
  return {
    baselineRunIds: config.baselineRunIds,
    coordinatorId: config.context.coordinatorId,
    distTag: config.context.spec.inputs['dist-tag'] ?? 'latest',
    packageName: config.packageName,
    repository: config.repository,
    ref: config.context.ref,
    schemaVersion: 1,
    specHash: config.context.specHash,
    taskName: config.taskName,
  }
}

function publishJournalMatches(
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>,
  config: {
    repository: string
    taskName: string
    packageName: string
    spec: WorkflowDispatchSpec
  },
  context: { specHash: string; ref: string },
): boolean {
  return (
    journal.repository.toLowerCase() === config.repository.toLowerCase() &&
    journal.taskName === config.taskName &&
    journal.packageName === config.packageName &&
    ((journal.specHash === context.specHash && journal.ref === context.ref) ||
      (Boolean(journal.pendingPullRequest) && isNpmPublishResumeSpec(config)))
  )
}

function isNpmPublishResumeSpec(config: {
  spec: WorkflowDispatchSpec
}): boolean {
  return (
    config.spec.inputs['resume-publish'] === 'true' &&
    /^keel-pack-[a-f\d]{40}$/u.test(
      config.spec.inputs['coverage-tooling-ref'] ?? '',
    )
  )
}

async function resolveNpmPublishRunId(config: {
  capture: typeof runCapture
  config: {
    cwd: string
    repository: string
    taskName: string
    packageName: string
  }
  context: ReturnType<typeof buildNpmPublishDispatchContext>
  dispatch: typeof runWorkflowDispatch
  journal: ReturnType<typeof readNpmPublishJournal>
  wait: (ms: number) => Promise<void>
}): Promise<number> {
  const intent = await ensureNpmPublishIntent(config)
  const baseline = new Set(intent.journal.baselineRunIds)
  let observed: WorkflowRun | undefined
  if (!intent.isNew) {
    observed = await waitForUniqueRun({
      capture: config.capture,
      cwd: config.config.cwd,
      title: config.context.title,
      baseline,
      wait: config.wait,
      multipleMessage:
        'Multiple new publish runs match this task; refusing ambiguous continuation.',
    })
  }
  if (!observed) {
    await dispatchNpmPublish(
      config.dispatch,
      config.context.spec,
      config.config.cwd,
    )
    observed = await waitForUniqueRun({
      capture: config.capture,
      cwd: config.config.cwd,
      title: config.context.title,
      baseline,
      wait: config.wait,
      multipleMessage:
        'Multiple new publish runs match this task; refusing ambiguous continuation.',
    })
  }
  const runId = observed?.databaseId
  if (runId === undefined) {
    throw new Error(
      'Dispatched publish workflow run was not observable; rerun to resume by task name.',
    )
  }
  writeNpmPublishJournal(config.config.cwd, {
    ...intent.journal,
    dispatchRunId: runId,
  })
  return runId
}

async function ensureNpmPublishIntent(config: {
  capture: typeof runCapture
  config: {
    cwd: string
    repository: string
    taskName: string
    packageName: string
  }
  context: ReturnType<typeof buildNpmPublishDispatchContext>
  journal: ReturnType<typeof readNpmPublishJournal>
}): Promise<{
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>
  isNew: boolean
}> {
  if (config.journal) {
    return { journal: config.journal, isNew: false }
  }
  const runs = await listNpmWorkflowRuns(config.capture, config.config.cwd)
  const baselineRunIds = runs.flatMap(run =>
    typeof run.databaseId === 'number' ? [run.databaseId] : [],
  )
  const journal = buildNpmPublishIntent({
    baselineRunIds,
    context: config.context,
    packageName: config.config.packageName,
    repository: config.config.repository,
    taskName: config.config.taskName,
  })
  writeNpmPublishJournal(config.config.cwd, journal)
  return { journal, isNew: true }
}

async function dispatchNpmPublish(
  dispatch: typeof runWorkflowDispatch,
  spec: WorkflowDispatchSpec,
  cwd: string,
): Promise<void> {
  if ((await dispatch(spec, { cwd })) !== 0) {
    throw new Error('Could not dispatch publish-npm.yml.')
  }
}

async function waitForUniqueRun(config: {
  capture: typeof runCapture
  cwd: string
  title: string
  baseline: ReadonlySet<number>
  wait: (ms: number) => Promise<void>
  multipleMessage: string
}): Promise<WorkflowRun | undefined> {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const matches = await matchingRun(
      config.capture,
      config.cwd,
      config.title,
      config.baseline,
    )
    if (matches.length > 1) {
      throw new Error(config.multipleMessage)
    }
    const match = matches[0]
    if (match) {
      return match
    }
    await config.wait(5000)
  }
  return undefined
}

export async function finalizeNpmPublish(config: {
  expectedRunAttempt?: number | undefined
  cwd: string
  repository: string
  runId: number
  packageName: string
  deps?: NpmPublishFinalizeDeps | undefined
}): Promise<{ kind: 'published' } | PendingNpmReleasePullRequest> {
  const deps = config.deps ?? {}
  const capture = deps.capture ?? runCapture
  const journal = readNpmPublishJournal(config.cwd)
  assertPublishContinuation(journal, config.repository, config.runId)
  if (journal.published) {
    return { kind: 'published' }
  }
  const publishStages = await readPublishStagesEvidence(
    config,
    journal,
    capture,
  )
  if (publishStages.kind === 'pending-pull-request') {
    writeNpmPublishJournal(config.cwd, {
      ...journal,
      pendingPullRequest: publishStages.url,
    })
    return publishStages
  }
  let activeJournal = journal
  let lastProof: PublishStageProof | undefined
  const completed = new Map(
    (journal.completedStages ?? []).map(stage => [stage.name, stage]),
  )
  for (const publishStage of publishStages.stages) {
    if (completed.has(publishStage.stage.name)) {
      continue
    }
    const sameActiveStage =
      activeJournal.stageId === publishStage.stage.stageId &&
      activeJournal.packageName === publishStage.stage.name
    const stageJournal = sameActiveStage
      ? {
          ...activeJournal,
          packageName: publishStage.stage.name,
          sourceSha: publishStage.sourceSha,
          stageId: publishStage.stage.stageId,
          targetVersion: publishStage.stage.version,
        }
      : {
          ...activeJournal,
          approved: false,
          packageName: publishStage.stage.name,
          published: false,
          sourceSha: publishStage.sourceSha,
          stageId: publishStage.stage.stageId,
          stageSha1: undefined,
          stageSha512: undefined,
          targetVersion: publishStage.stage.version,
        }
    const observedJournal = cachePublishSourceRunAttempt(
      stageJournal,
      publishStage.runAttempt,
      publishStage,
    )
    if (!observedJournal) {
      throw new Error(
        `Could not bind ${publishStage.stage.name} stage evidence to its run attempt.`,
      )
    }
    writeNpmPublishJournal(config.cwd, observedJournal)
    const publishContext = resolveNpmPublishContext({
      versionSource: { name: publishStage.stage.name },
    })
    if (
      !observedJournal.approved &&
      !(await (deps.ensureIdentity ?? ensureNpmIdentity)(
        publishStage.stage.name,
        { publishContext },
      ))
    ) {
      throw new NpmPublishRetryError('NPM_AUTH_REQUIRED', { retryable: false })
    }
    const proof = hasReusableApprovalEvidence(
      observedJournal,
      config.runId,
      publishStage.sourceSha,
    )
      ? await resumeNpmApproval(config, observedJournal, publishStage, deps)
      : await approveNpmStage(config, observedJournal, publishStage, deps)
    await publishVerifiedNpmRelease(config, proof, deps, {
      markPublished: false,
    })
    lastProof = proof
    const stageRecord: NpmPublishCompletedStage = {
      name: proof.stageName,
      sourceSha: proof.sourceSha,
      stageId: proof.stageId,
      stageSha1: proof.stageSha1,
      stageSha512: proof.stageSha512,
      version: proof.stageVersion,
    }
    completed.set(stageRecord.name, stageRecord)
    activeJournal = {
      ...proof.journal,
      approved: false,
      completedStages: [...completed.values()],
      packageName: undefined,
      published: false,
      publishSourceRunAttempt: undefined,
      sourceSha: undefined,
      stageId: undefined,
      stageSha1: undefined,
      stageSha512: undefined,
      targetVersion: undefined,
    }
    writeNpmPublishJournal(config.cwd, activeJournal)
  }
  if (completed.size !== publishStages.stages.length) {
    throw new Error('Not every announced workspace package was finalized.')
  }
  const finalStage = lastProof
    ? {
        name: lastProof.stageName,
        sourceSha: lastProof.sourceSha,
        stageId: lastProof.stageId,
        stageSha1: lastProof.stageSha1,
        stageSha512: lastProof.stageSha512,
        version: lastProof.stageVersion,
      }
    : [...completed.values()].at(-1)
  if (!finalStage) {
    throw new Error('No workspace package stage was finalized.')
  }
  writeNpmPublishJournal(config.cwd, {
    ...activeJournal,
    approved: true,
    packageName: finalStage.name,
    published: true,
    sourceSha: finalStage.sourceSha,
    stageId: finalStage.stageId,
    stageSha1: finalStage.stageSha1,
    stageSha512: finalStage.stageSha512,
    targetVersion: finalStage.version,
  })
  return { kind: 'published' }
}

export function assertPublishContinuation(
  journal: ReturnType<typeof readNpmPublishJournal>,
  repository: string,
  runId: number,
): asserts journal is NonNullable<ReturnType<typeof readNpmPublishJournal>> {
  if (
    !journal ||
    journal.dispatchRunId !== runId ||
    journal.repository.toLowerCase() !== repository.toLowerCase()
  ) {
    throw new Error(
      'Publish continuation does not match the persisted dispatch identity.',
    )
  }
}

export function hasReusableApprovalEvidence(
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>,
  runId: number,
  sourceSha: string,
): boolean {
  return (
    typeof journal.stageId === 'string' &&
    typeof journal.stageSha1 === 'string' &&
    /^[A-Za-z0-9+/]{86}==$/u.test(journal.stageSha512 ?? '') &&
    typeof journal.targetVersion === 'string' &&
    typeof journal.sourceSha === 'string' &&
    journal.dispatchRunId === runId &&
    journal.sourceSha === sourceSha
  )
}

interface PublishStageProof {
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>
  stageId: string
  stageName: string
  stageVersion: string
  stageSha1: string
  stageSha512: string
  sourceSha: string
}

async function resumeNpmApproval(
  config: { cwd: string; runId: number },
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>,
  evidence: PublishStageEvidence,
  deps: NpmPublishFinalizeDeps,
): Promise<PublishStageProof> {
  const stageId = journal.stageId!
  const stageVersion = journal.targetVersion!
  const sourceSha = journal.sourceSha!
  const stageSha1 = journal.stageSha1!
  const stageSha512 = journal.stageSha512
  if (!stageSha512) {
    throw new Error('Journal is missing the pre-approval staged SHA-512.')
  }
  if (sourceSha !== evidence.sourceSha) {
    throw new Error(
      'Published continuation source differs from its approval journal.',
    )
  }
  const stageName = evidence.stage.name
  let approvedJournal = journal
  if (!journal.approved) {
    const outcome = await (deps.approve ?? runNpmApprove)({
      expectedStage: {
        stageId,
        name: stageName,
        shasum: stageSha1,
        version: stageVersion,
      },
      sourceBinding: { publishRunId: config.runId, sourceSha },
    })
    if (
      !approvalMatchesProof(outcome, {
        stageId,
        stageName,
        stageVersion,
        stageSha1,
        stageSha512,
      })
    ) {
      throw new Error(
        `Approval continuation did not verify ${stageName}@${stageVersion}.`,
      )
    }
    approvedJournal = { ...journal, approved: true }
    writeNpmPublishJournal(config.cwd, approvedJournal)
  }
  return {
    journal: approvedJournal,
    stageId,
    stageName,
    stageVersion,
    stageSha1,
    stageSha512,
    sourceSha,
  }
}

async function approveNpmStage(
  config: {
    cwd: string
    runId: number
    repository: string
    packageName: string
  },
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>,
  evidence: PublishStageEvidence,
  deps: NpmPublishFinalizeDeps,
): Promise<PublishStageProof> {
  const stage = await captureStagedNpmPackage(config, journal, evidence)
  const outcome = await (deps.approve ?? runNpmApprove)({
    expectedStage: {
      stageId: stage.stageId,
      name: stage.stageName,
      shasum: stage.stageSha1,
      version: stage.stageVersion,
    },
    sourceBinding: {
      publishRunId: config.runId,
      sourceSha: evidence.sourceSha,
    },
  })
  if (
    !approvalMatchesProof(outcome, {
      stageId: stage.stageId,
      stageName: stage.stageName,
      stageVersion: stage.stageVersion,
      stageSha1: stage.stageSha1,
      stageSha512: stage.stageSha512,
    })
  ) {
    throw new Error(
      `Approval did not complete for ${stage.stageName}@${stage.stageVersion}.`,
    )
  }
  const approvedJournal = {
    ...stage.journal,
    approved: true,
  }
  writeNpmPublishJournal(config.cwd, approvedJournal)
  return { ...stage, journal: approvedJournal, sourceSha: evidence.sourceSha }
}

async function captureStagedNpmPackage(
  config: { cwd: string },
  journal: NonNullable<ReturnType<typeof readNpmPublishJournal>>,
  evidence: PublishStageEvidence,
): Promise<PublishStageProof> {
  const stageId = evidence.stage.stageId
  const entries = await listStagedPackages()
  const entry = entries.find(
    candidate =>
      candidate.stageId === stageId &&
      candidate.name === evidence.stage.name &&
      candidate.version === evidence.stage.version &&
      typeof candidate.shasum === 'string',
  )
  if (!entry?.shasum) {
    throw new NpmPublishRetryError('NPM_STAGE_UNAVAILABLE', { retryable: true })
  }
  if (journal.stageSha1 !== undefined && journal.stageSha1 !== entry.shasum) {
    throw new Error(
      'Current staged SHA-1 differs from the persisted stage identity.',
    )
  }
  writeNpmPublishJournal(config.cwd, { ...journal, stageSha1: entry.shasum })
  const stagedTarball = await defaultDownloadStagedTarball(stageId)
  if (!stagedTarball) {
    throw new NpmPublishRetryError('NPM_STAGE_DOWNLOAD_UNAVAILABLE', {
      retryable: true,
    })
  }
  let digest: TarballDigest
  try {
    digest = hashTarball(stagedTarball)
  } finally {
    safeDeleteSync(path.dirname(stagedTarball))
  }
  if (digest.shasum !== entry.shasum) {
    throw new Error('Downloaded staged bytes do not match npm stage SHA-1.')
  }
  const stage = {
    stageId,
    stageName: evidence.stage.name,
    stageVersion: evidence.stage.version,
    stageSha1: entry.shasum,
    stageSha512: digest.integrity.slice('sha512-'.length),
  }
  const nextJournal = {
    ...journal,
    sourceSha: evidence.sourceSha,
    stageId,
    stageSha1: stage.stageSha1,
    stageSha512: stage.stageSha512,
    targetVersion: stage.stageVersion,
  }
  writeNpmPublishJournal(config.cwd, nextJournal)
  return { ...stage, journal: nextJournal, sourceSha: evidence.sourceSha }
}

function approvalMatchesProof(
  outcome: Awaited<ReturnType<typeof runNpmApprove>>,
  expected: {
    stageId: string
    stageName: string
    stageVersion: string
    stageSha1: string
    stageSha512: string
  },
): boolean {
  return (
    (outcome.status === 'already-published' || outcome.status === 'approved') &&
    outcome.stage.stageId === expected.stageId &&
    outcome.stage.name === expected.stageName &&
    outcome.stage.version === expected.stageVersion &&
    outcome.registry?.published === true &&
    outcome.registry.integrity === `sha512-${expected.stageSha512}`
  )
}

export async function publishVerifiedNpmRelease(
  config: { cwd: string; packageName: string; repository: string },
  proof: PublishStageProof,
  deps: NpmPublishFinalizeDeps,
  options?: { markPublished?: boolean | undefined } | undefined,
): Promise<void> {
  const releaseIdentity = {
    registry: 'npm' as const,
    name: proof.stageName,
    version: proof.stageVersion,
    sourceSha: proof.sourceSha,
  }
  await (deps.authorizeRelease ?? authorizeNpmReleaseApproval)(
    releaseIdentity,
    proof.stageId,
    `sha1-${proof.stageSha1}`,
  )
  if (
    !(await (deps.isPublished ?? isAlreadyPublished)(
      proof.stageName,
      proof.stageVersion,
    ))
  ) {
    throw new NpmPublishRetryError('NPM_REGISTRY_PENDING', { retryable: true })
  }
  const publicArtifact = await (
    deps.verifyPublishedArtifact ?? verifyNpmPublishedArtifact
  )({
    fetchVersions: deps.fetchVersionTrust ?? fetchVersionTrustInfo,
    name: proof.stageName,
    sha1: proof.stageSha1,
    sha512: proof.stageSha512,
    version: proof.stageVersion,
  })
  if (publicArtifact.kind === 'pending') {
    throw new NpmPublishRetryError('NPM_REGISTRY_PENDING', { retryable: true })
  }
  if (publicArtifact.kind === 'mismatch') {
    throw new Error(
      `Public npm release verification failed: ${publicArtifact.detail}.`,
    )
  }
  const release = await (deps.release ?? runReleaseStage)({
    approveReceipt: {
      at: new Date().toISOString(),
      detail: 'approved exact staged package with npm confirmation',
      dryRun: false,
      key: proof.stageVersion,
      status: 'passed',
    },
    stageId: proof.stageId,
    cwd: config.cwd,
    dryRun: false,
    releaseChecksums: {
      sha1: proof.stageSha1,
      sha512: proof.stageSha512,
      tarballName: `${proof.stageName.replace(/^@[^/]+\//u, '')}-${proof.stageVersion}.tgz`,
      version: proof.stageVersion,
    },
    stagedSha: proof.sourceSha,
    targetVersion: proof.stageVersion,
  })
  if (release.status !== 'passed') {
    throw new Error(release.detail)
  }
  await (deps.recordPublished ?? recordNpmReleasePublished)(releaseIdentity)
  if (options?.markPublished !== false) {
    writeNpmPublishJournal(config.cwd, {
      ...proof.journal,
      approved: true,
      published: true,
      sourceSha: proof.sourceSha,
      stageId: proof.stageId,
      stageSha1: proof.stageSha1,
      stageSha512: proof.stageSha512,
      targetVersion: proof.stageVersion,
    })
  }
}

async function matchingRun(
  capture: typeof runCapture,
  cwd: string,
  title: string,
  baseline: ReadonlySet<number>,
): Promise<WorkflowRun[]> {
  return (await listNpmWorkflowRuns(capture, cwd)).filter(
    run =>
      run.name === title &&
      run.event === 'workflow_dispatch' &&
      typeof run.databaseId === 'number' &&
      !baseline.has(run.databaseId),
  )
}

async function listNpmWorkflowRuns(
  capture: typeof runCapture,
  cwd: string,
): Promise<WorkflowRun[]> {
  const result = await capture(
    'gh',
    [
      'run',
      'list',
      '--workflow',
      'publish-npm.yml',
      '--json',
      'databaseId,name,event',
      '--limit',
      '100',
    ],
    cwd,
  )
  if (result.code !== 0) {
    throw new Error('Could not inspect publish workflow runs.')
  }
  return parseRuns(result.stdout)
}

function watchNpmRun(config: {
  capture: typeof runCapture
  cwd: string
  runId: number
  title: string
  wait: (ms: number) => Promise<void>
}): Promise<{ runId: number; headSha: string }> {
  return watchNpmWorkflowRun({
    ...config,
  })
}
