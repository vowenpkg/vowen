import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'

import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { createCiFixGithubStore } from './task/store.mts'
import type { CiFixAggregateSnapshot } from './task/snapshot.mts'
import type { CiFixGithubStoreConfig } from './task/store/types.mts'
import {
  createCiFixGithubRuntimeFromEnvironment,
  CI_FIX_STORE_BRANCH,
  CI_FIX_STORE_PATH,
} from './task/store/transport.mts'
import type { CiFixGithubRuntime } from './task/store/transport.mts'

const WORKFLOW_NAME = 'ci: gates'
const WORKFLOW_PATH = '.github/workflows/ci-gates.yml'
const MAX_CAS_ATTEMPTS = 3
const MAX_OPERATION_RECEIPTS = 256

export interface CiFixObservationRun {
  readonly conclusion?: unknown
  readonly event?: unknown
  readonly head_branch?: unknown
  readonly head_repository?: unknown
  readonly head_sha?: unknown
  readonly id?: unknown
  readonly name?: unknown
  readonly path?: unknown
  readonly repository?: unknown
  readonly run_attempt?: unknown
  readonly status?: unknown
}

export interface CiFixObservationRepository {
  readonly default_branch?: unknown
  readonly full_name?: unknown
  readonly id?: unknown
}

export interface CiFixObservationReference {
  readonly object?: unknown
}

export type CiFixObservationOutcome =
  | {
      readonly status: 'observed' | 'duplicate'
      readonly operationId: string
      readonly revision: number
    }
  | { readonly status: 'ineligible'; readonly reason: string }
  | { readonly status: 'stopped'; readonly reason: string }
  | { readonly status: 'conflict'; readonly reason: string }
  | { readonly status: 'unknown'; readonly reason: string }

export interface CiFixObservationStore {
  read(): Promise<{
    readonly blobSha: string
    readonly snapshot: CiFixAggregateSnapshot
  }>
  compareAndSwap: ReturnType<typeof createCiFixGithubStore>['compareAndSwap']
}

export interface CiFixObservationDependencies {
  readonly createStore: (
    config: CiFixGithubStoreConfig,
  ) => CiFixObservationStore
  readonly read: <T>(endpoint: string) => Promise<T>
  readonly repository: string
  readonly storeConfig: (repositoryId: number) => CiFixGithubStoreConfig
}

export function createCiFixObservationDependencies(
  runtime: CiFixGithubRuntime,
): CiFixObservationDependencies {
  return {
    createStore: (config: CiFixGithubStoreConfig) =>
      createCiFixGithubStore(config, runtime.transport),
    read: runtime.read,
    repository: runtime.repository,
    storeConfig: runtime.storeConfig,
  }
}

export async function observeCiFixRun(
  runId: number,
  dependencies: CiFixObservationDependencies,
): Promise<CiFixObservationOutcome> {
  if (!positiveInteger(runId)) {
    throw new TypeError('CI fix observation run ID must be a positive integer')
  }
  const run = await dependencies.read<CiFixObservationRun>(
    `/repos/${dependencies.repository}/actions/runs/${runId}`,
  )
  const repository = await dependencies.read<CiFixObservationRepository>(
    `/repos/${dependencies.repository}`,
  )
  const decision = await classifyCiFixObservation(
    runId,
    dependencies.repository,
    run,
    repository,
    dependencies.read,
  )
  if (!decision.eligible) {
    return { reason: decision.reason, status: 'ineligible' }
  }

  const store = dependencies.createStore(
    dependencies.storeConfig(decision.repositoryId),
  )
  const operationId = `observe:${decision.repositoryId}:${runId}:${decision.runAttempt}`
  const requestDigest = observationDigest({
    headSha: decision.headSha,
    repositoryId: decision.repositoryId,
    runAttempt: decision.runAttempt,
    runId,
  })

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const previous = await store.read()
    if (previous.snapshot.control.mode !== 'stopped') {
      return {
        reason: 'control is running; observation mode requires stopped control',
        status: 'stopped',
      }
    }
    const receipt = previous.snapshot.operations.find(
      operation => operation.operationId === operationId,
    )
    if (receipt !== undefined) {
      if (receipt.requestDigest !== requestDigest) {
        return {
          reason: 'observation identity already has a different receipt digest',
          status: 'unknown',
        }
      }
      return {
        operationId,
        revision: receipt.appliedRevision,
        status: 'duplicate',
      }
    }
    if (previous.snapshot.operations.length >= MAX_OPERATION_RECEIPTS) {
      return {
        reason: 'observation receipt store is at its fixed capacity',
        status: 'stopped',
      }
    }

    const nextRevision = previous.snapshot.revision + 1
    const nextSnapshot: CiFixAggregateSnapshot = {
      ...previous.snapshot,
      operations: [
        ...previous.snapshot.operations,
        { appliedRevision: nextRevision, operationId, requestDigest },
      ],
      revision: nextRevision,
    }
    const result = await store.compareAndSwap(previous, nextSnapshot, {
      operationId,
      requestDigest,
    })
    if (result.status === 'committed') {
      return {
        operationId,
        revision: result.value.snapshot.revision,
        status: 'observed',
      }
    }
    if (result.status === 'conflict') continue
    if (result.status === 'unknown') {
      const reconciled = await findCiFixObservationReceipt(
        store,
        operationId,
        requestDigest,
      )
      if (reconciled !== undefined) {
        return {
          operationId,
          revision: reconciled.appliedRevision,
          status: 'observed',
        }
      }
      return {
        reason: 'store write outcome is unknown; reconcile before retrying',
        status: 'unknown',
      }
    }
    return { reason: result.reason, status: 'stopped' }
  }
  return {
    reason: 'store changed during every bounded compare-and-swap attempt',
    status: 'conflict',
  }
}

export async function main(
  options: {
    argv?: readonly string[] | undefined
    runtime?: CiFixGithubRuntime | undefined
  } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? getScriptArgs()
  const { values } = parseArgs({
    args: [...argv],
    allowPositionals: false,
    strict: true,
    options: {
      'run-id': { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  const runId = Number(values['run-id'])
  if (!positiveInteger(runId)) {
    throw new Error(
      'CI fix observation failed. Where: --run-id. Saw: missing or invalid run ID; wanted a positive Actions run ID. Fix: pass --run-id from the trusted workflow event.',
    )
  }
  const runtime = options.runtime ?? createCiFixGithubRuntimeFromEnvironment()
  const observation = await observeCiFixRun(
    runId,
    createCiFixObservationDependencies(runtime),
  )
  return {
    exitCode:
      observation.status === 'conflict' || observation.status === 'unknown'
        ? 1
        : 0,
    data: {
      durable:
        observation.status === 'observed' || observation.status === 'duplicate',
      dispatchEnabled: false,
      observationMode: true,
      observation,
      repairAdmitted: false,
      repairDispatched: false,
      repairCapacityReserved: false,
      storeBranch: CI_FIX_STORE_BRANCH,
      storePath: CI_FIX_STORE_PATH,
    },
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'observe an eligible failed default-branch CI run and persist an idempotent receipt',
  help: 'Usage: pnpm run ci:fix:observe --run-id <id> --json\nReads the run and current default-branch head from GitHub. Writes one observation receipt to the fixed CI fix store. It never dispatches repair or reserves repair capacity.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

async function classifyCiFixObservation(
  requestedRunId: number,
  repositoryName: string,
  run: CiFixObservationRun,
  repository: CiFixObservationRepository,
  read: CiFixObservationDependencies['read'],
): Promise<
  | {
      readonly eligible: true
      readonly headSha: string
      readonly repositoryId: number
      readonly runAttempt: number
    }
  | { readonly eligible: false; readonly reason: string }
> {
  const repositoryId = repository['id']
  const canonicalName = repository['full_name']
  const defaultBranch = repository['default_branch']
  if (
    !positiveInteger(repositoryId) ||
    !sameRepository(canonicalName, repositoryName) ||
    typeof defaultBranch !== 'string' ||
    defaultBranch.length === 0
  ) {
    return {
      eligible: false,
      reason: 'repository identity is incomplete or mismatched',
    }
  }

  const runRepository = objectRecord(run['repository'])
  const headRepository = objectRecord(run['head_repository'])
  if (
    run['id'] !== requestedRunId ||
    runRepository['id'] !== repositoryId ||
    !sameRepository(runRepository['full_name'], repositoryName) ||
    headRepository['id'] !== repositoryId ||
    !sameRepository(headRepository['full_name'], repositoryName)
  ) {
    return {
      eligible: false,
      reason: 'run repository identity is not this repository',
    }
  }
  if (
    run['name'] !== WORKFLOW_NAME ||
    typeof run['path'] !== 'string' ||
    run['path'].split('@', 1)[0] !== WORKFLOW_PATH
  ) {
    return {
      eligible: false,
      reason: 'run is not the required ci: gates workflow',
    }
  }
  if (
    run['event'] !== 'push' ||
    run['head_branch'] !== defaultBranch ||
    run['status'] !== 'completed' ||
    run['conclusion'] !== 'failure'
  ) {
    return {
      eligible: false,
      reason: 'run is not a failed default-branch push',
    }
  }
  const headSha = run['head_sha']
  const runAttempt = run['run_attempt']
  if (!validGitSha(headSha) || !positiveInteger(runAttempt)) {
    return { eligible: false, reason: 'run SHA or attempt is invalid' }
  }

  const reference = await read<CiFixObservationReference>(
    `/repos/${repositoryName}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
  )
  const referenceObject = objectRecord(reference['object'])
  if (referenceObject['sha'] !== headSha) {
    return {
      eligible: false,
      reason: 'run SHA is stale for the current default branch',
    }
  }
  return { eligible: true, headSha, repositoryId, runAttempt }
}

async function findCiFixObservationReceipt(
  store: CiFixObservationStore,
  operationId: string,
  requestDigest: string,
): Promise<CiFixAggregateSnapshot['operations'][number] | undefined> {
  try {
    const stored = await store.read()
    const receipt = stored.snapshot.operations.find(
      operation => operation.operationId === operationId,
    )
    return receipt?.requestDigest === requestDigest ? receipt : undefined
  } catch {
    return undefined
  }
}

function observationDigest(input: {
  readonly headSha: string
  readonly repositoryId: number
  readonly runAttempt: number
  readonly runId: number
}): string {
  const encoded = JSON.stringify([
    input.repositoryId,
    input.runId,
    input.runAttempt,
    input.headSha,
    WORKFLOW_NAME,
    WORKFLOW_PATH,
    'push',
    'failure',
  ])
  return `sha256:${createHash('sha256').update(encoded).digest('hex')}`
}

function sameRepository(left: unknown, right: string): boolean {
  return typeof left === 'string' && left.toLowerCase() === right.toLowerCase()
}

function objectRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return Object.create(null) as Record<string, unknown>
}

function validGitSha(value: unknown): value is string {
  return (
    typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/u.test(value)
  )
}

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}
