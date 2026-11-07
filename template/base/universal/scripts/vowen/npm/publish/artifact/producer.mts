import crypto from 'node:crypto'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { requestGithubDispatchApi } from '../../../registry/github-dispatch.mts'
import { rootPath, runCapture } from '../../../registry/shared.mts'
import type { ReleaseIdentity } from '../../../release/record/model.mts'
import {
  readNpmReleaseArtifactProducer,
  recordNpmReleaseArtifactProducer,
} from '../../../release/record/artifact.mts'
import type { ReleaseArtifactProducer } from '../../../release/record/model.mts'
import {
  validateNpmArtifactExpectation,
  validateNpmArtifactRun,
} from './run.mts'
import { validateNpmArtifactReceiptExpectation } from './receipt.mts'
import type { NpmArtifactSelectionExpectation } from './select.mts'
import { selectNpmReleaseArtifact } from './select.mts'
import { prepareNpmReleaseArtifact } from './prepare.mts'
import type { PreparedNpmReleaseArtifact } from './prepare.mts'
import { readNpmReleaseArtifact } from './verify.mts'
import { watchNpmWorkflowRun } from '../workflow-run.mts'

export type NpmArtifactProducerExpectation = Omit<
  NpmArtifactSelectionExpectation,
  'runId' | 'qualificationRunAttempt'
>

interface NpmArtifactProducerWatchConfig {
  cwd: string
  runId: number
  title: string
}

interface NpmArtifactProducerDependencies {
  cwd: string | undefined
  readRecord: typeof readNpmReleaseArtifactProducer
  writeRecord: typeof recordNpmReleaseArtifactProducer
  request: typeof requestGithubDispatchApi
  watch: NonNullable<PrepareNpmArtifactProducerOptions['watch']>
  prepare: typeof prepareNpmReleaseArtifact
  readArtifact: typeof readNpmReleaseArtifact
  dispatchId: () => string
}

export interface PrepareNpmArtifactProducerOptions {
  cwd?: string | undefined
  readRecord?: typeof readNpmReleaseArtifactProducer | undefined
  writeRecord?: typeof recordNpmReleaseArtifactProducer | undefined
  request?: typeof requestGithubDispatchApi | undefined
  watch?:
    | ((config: NpmArtifactProducerWatchConfig) => Promise<{
        runId: number
        headSha: string
      }>)
    | undefined
  prepare?: typeof prepareNpmReleaseArtifact | undefined
  readArtifact?: typeof readNpmReleaseArtifact | undefined
  dispatchId?: (() => string) | undefined
}

function producerIdentity(
  expected: NpmArtifactProducerExpectation,
): ReleaseIdentity {
  return {
    registry: 'npm',
    name: expected.packageName,
    version: expected.packageVersion,
    sourceSha: expected.sourceSha,
  }
}

function normalizeProducerDependencies(
  options?: PrepareNpmArtifactProducerOptions | undefined,
): NpmArtifactProducerDependencies {
  const normalizedOptions = { __proto__: null, ...options }
  const watch =
    normalizedOptions.watch ??
    (async (config: NpmArtifactProducerWatchConfig) =>
      await watchNpmWorkflowRun({
        ...config,
        capture: runCapture,
        wait: sleep,
      }))
  return {
    __proto__: null,
    cwd: normalizedOptions.cwd,
    readRecord: normalizedOptions.readRecord ?? readNpmReleaseArtifactProducer,
    writeRecord:
      normalizedOptions.writeRecord ?? recordNpmReleaseArtifactProducer,
    request: normalizedOptions.request ?? requestGithubDispatchApi,
    watch,
    prepare: normalizedOptions.prepare ?? prepareNpmReleaseArtifact,
    readArtifact: normalizedOptions.readArtifact ?? readNpmReleaseArtifact,
    dispatchId: normalizedOptions.dispatchId ?? crypto.randomUUID,
  } as NpmArtifactProducerDependencies
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function workflowDispatchEndpoint(
  expected: NpmArtifactProducerExpectation,
): string {
  const workflowId = expected.workflowPath.slice('.github/workflows/'.length)
  return `repos/${expected.repository}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`
}

function parseWorkflowRunId(response: Buffer): number {
  let parsed: unknown
  try {
    parsed = JSON.parse(response.toString('utf8')) as unknown
  } catch {
    throw new Error('GitHub did not return the dispatched npm workflow run ID.')
  }
  if (
    !isPlainObject(parsed) ||
    !isPositiveSafeInteger(parsed['workflow_run_id'])
  ) {
    throw new Error('GitHub did not return the dispatched npm workflow run ID.')
  }
  return parsed['workflow_run_id']
}

function selectedArtifact(
  expected: NpmArtifactProducerExpectation,
  producer: ReleaseArtifactProducer,
): NpmArtifactSelectionExpectation & {
  artifactId: number
  runAttempt: number
} {
  if (
    producer.runId === undefined ||
    producer.qualificationRunAttempt === undefined ||
    producer.artifactId === undefined ||
    producer.runAttempt === undefined
  ) {
    throw new Error('The npm artifact producer selection is incomplete.')
  }
  return {
    __proto__: null,
    ...expected,
    runId: producer.runId,
    qualificationRunAttempt: producer.qualificationRunAttempt,
    artifactId: producer.artifactId,
    runAttempt: producer.runAttempt,
  } as NpmArtifactSelectionExpectation & {
    artifactId: number
    runAttempt: number
  }
}

async function prepareRecordedSelection(
  expected: NpmArtifactProducerExpectation,
  producer: ReleaseArtifactProducer,
  prepare: typeof prepareNpmReleaseArtifact,
  readArtifact: typeof readNpmReleaseArtifact,
): Promise<PreparedNpmReleaseArtifact> {
  const selected = selectedArtifact(expected, producer)
  const selectRecorded = async (
    selectionExpected: NpmArtifactSelectionExpectation,
  ) => {
    if (
      selectionExpected.runId !== selected.runId ||
      selectionExpected.qualificationRunAttempt !==
        selected.qualificationRunAttempt
    ) {
      throw new Error('The npm artifact selection identity changed.')
    }
    return {
      __proto__: null,
      selected,
      artifact: await readArtifact(selected),
    }
  }
  return await prepare(selected, { selectArtifact: selectRecorded })
}

async function resolveNpmArtifactProducer(
  expected: NpmArtifactProducerExpectation,
  identity: ReleaseIdentity,
  dependencies: NpmArtifactProducerDependencies,
): Promise<ReleaseArtifactProducer> {
  let producer = await dependencies.readRecord(identity)
  if (!producer) {
    producer = await dependencies.writeRecord(identity, {
      workflowPath: expected.workflowPath,
      dispatchId: dependencies.dispatchId(),
    })
    const response = await dependencies.request(
      workflowDispatchEndpoint(expected),
      {
        method: 'POST',
        input: {
          ref: `v${expected.packageVersion}`,
          inputs: {
            'source-sha': expected.sourceSha,
            'package-version': expected.packageVersion,
            'dispatch-id': producer.dispatchId,
          },
          return_run_details: true,
        },
      },
    )
    producer = await dependencies.writeRecord(identity, {
      ...producer,
      runId: parseWorkflowRunId(response),
    })
  } else if (producer.runId === undefined) {
    throw new Error(
      'The npm artifact dispatch outcome is unknown. Recover its exact GitHub Actions run ID, record it, then resume; do not dispatch again.',
    )
  }

  if (producer.workflowPath !== expected.workflowPath) {
    throw new Error('The saved npm artifact workflow path does not match.')
  }
  return producer
}

async function readNpmArtifactRun(
  endpoint: string,
  request: typeof requestGithubDispatchApi,
): Promise<Record<string, unknown>> {
  const response = await request(endpoint)
  let parsed: unknown
  try {
    parsed = JSON.parse(response.toString('utf8')) as unknown
  } catch {
    throw new Error('The npm artifact workflow run response is invalid.')
  }
  if (!isPlainObject(parsed)) {
    throw new Error('The npm artifact workflow run response is invalid.')
  }
  return parsed
}

function validateInitialNpmArtifactRun(
  run: Record<string, unknown>,
  expected: NpmArtifactProducerExpectation,
  runId: number,
): string {
  if (
    run['id'] !== runId ||
    run['event'] !== 'workflow_dispatch' ||
    run['path'] !== expected.workflowPath ||
    !isPlainObject(run['repository']) ||
    run['repository']['full_name'] !== expected.repository ||
    !isPlainObject(run['head_repository']) ||
    run['head_repository']['full_name'] !== expected.repository ||
    typeof run['head_sha'] !== 'string' ||
    run['head_sha'].toLowerCase() !== expected.sourceSha.toLowerCase() ||
    typeof run['name'] !== 'string' ||
    run['name'].length === 0
  ) {
    throw new Error('The npm artifact workflow run identity is invalid.')
  }
  return run['name']
}

async function watchNpmArtifactRun(
  expected: NpmArtifactProducerExpectation,
  producer: ReleaseArtifactProducer,
  dependencies: NpmArtifactProducerDependencies,
): Promise<{ runId: number; runAttempt: number; sourceSha: string }> {
  if (producer.runId === undefined) {
    throw new Error('The npm artifact producer run ID is missing.')
  }
  const runEndpoint = `repos/${expected.repository}/actions/runs/${producer.runId}`
  const initialRun = await readNpmArtifactRun(runEndpoint, dependencies.request)
  const title = validateInitialNpmArtifactRun(
    initialRun,
    expected,
    producer.runId,
  )
  const watched = await dependencies.watch({
    cwd: dependencies.cwd ?? rootPath,
    runId: producer.runId,
    title,
  })
  if (watched.runId !== producer.runId) {
    throw new Error('The npm artifact workflow watcher returned another run.')
  }
  const run = await readNpmArtifactRun(runEndpoint, dependencies.request)
  const validated = validateNpmArtifactRun(run, {
    ...expected,
    runId: producer.runId,
  })
  if (watched.headSha.toLowerCase() !== validated.sourceSha) {
    throw new Error(
      'The npm artifact workflow watcher returned another source.',
    )
  }
  return validated
}

function validatePreparedNpmArtifactSelection(
  expected: NpmArtifactProducerExpectation,
  producer: ReleaseArtifactProducer,
  runAttempt: number,
  prepared: PreparedNpmReleaseArtifact,
): void {
  validateNpmArtifactReceiptExpectation(prepared.selected)
  if (
    prepared.selected.repository !== expected.repository ||
    prepared.selected.sourceSha.toLowerCase() !==
      expected.sourceSha.toLowerCase() ||
    prepared.selected.workflowPath !== expected.workflowPath ||
    prepared.selected.packageName !== expected.packageName ||
    prepared.selected.packageVersion !== expected.packageVersion ||
    prepared.selected.appleTeamId !== expected.appleTeamId ||
    prepared.selected.runId !== producer.runId ||
    prepared.selected.qualificationRunAttempt !== runAttempt
  ) {
    throw new Error('The prepared npm artifact selection identity changed.')
  }
}

async function prepareAndRecordNpmArtifactSelection(
  expected: NpmArtifactProducerExpectation,
  identity: ReleaseIdentity,
  producer: ReleaseArtifactProducer,
  runAttempt: number,
  dependencies: NpmArtifactProducerDependencies,
): Promise<PreparedNpmReleaseArtifact> {
  if (producer.runId === undefined) {
    throw new Error('The npm artifact producer run ID is missing.')
  }
  const prepared = await dependencies.prepare(
    {
      ...expected,
      runId: producer.runId,
      qualificationRunAttempt: runAttempt,
    },
    {
      selectArtifact: async selectionExpected =>
        await selectNpmReleaseArtifact(selectionExpected, {
          readArtifact: dependencies.readArtifact,
        }),
    },
  )
  try {
    validatePreparedNpmArtifactSelection(
      expected,
      producer,
      runAttempt,
      prepared,
    )
    await dependencies.writeRecord(identity, {
      ...producer,
      qualificationRunAttempt: runAttempt,
      artifactId: prepared.selected.artifactId,
      runAttempt: prepared.selected.runAttempt,
    })
  } catch (error) {
    await prepared.cleanup()
    throw error
  }
  return prepared
}

export async function prepareNpmArtifactProducer(
  expected: NpmArtifactProducerExpectation,
  options?: PrepareNpmArtifactProducerOptions | undefined,
): Promise<PreparedNpmReleaseArtifact> {
  validateNpmArtifactExpectation(expected)
  validateNpmArtifactReceiptExpectation({
    ...expected,
    runId: 1,
    runAttempt: 1,
  })
  const dependencies = normalizeProducerDependencies(options)
  const identity = producerIdentity(expected)
  const producer = await resolveNpmArtifactProducer(
    expected,
    identity,
    dependencies,
  )

  if (producer.artifactId !== undefined) {
    return await prepareRecordedSelection(
      expected,
      producer,
      dependencies.prepare,
      dependencies.readArtifact,
    )
  }
  const validated = await watchNpmArtifactRun(expected, producer, dependencies)
  return await prepareAndRecordNpmArtifactSelection(
    expected,
    identity,
    producer,
    validated.runAttempt,
    dependencies,
  )
}
