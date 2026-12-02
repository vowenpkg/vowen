import { parseArgs } from 'node:util'

import { getScriptArgs } from '../../../../process/script-output.mts'
import { isMainModule } from '../../../../process/is-main-module.mts'
import { runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'
import type { ScriptResult } from '../../../../process/script-result.mts'
import { parseCiFixAggregateSnapshot } from '../snapshot.mts'
import {
  createCiFixGithubRuntimeFromEnvironment,
  CI_FIX_STORE_BRANCH,
  CI_FIX_STORE_PATH,
  CI_FIX_STORE_POLICY_REVISION,
} from './transport.mts'
import type { CiFixGithubRuntime } from './transport.mts'

const MAX_SNAPSHOT_BYTES = 256 * 1024

export type CiFixStoreInitialization =
  | { readonly status: 'created'; readonly repositoryId: number }
  | { readonly status: 'exists'; readonly repositoryId: number }

export async function initializeCiFixStore(
  runtime: CiFixGithubRuntime,
  options: { readonly nowMs?: number | undefined } = {},
): Promise<CiFixStoreInitialization> {
  const nowMs = options.nowMs ?? Date.now()
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new TypeError('CI fix store initialization time is invalid')
  }
  const identity = await runtime.transport.identity()
  if (
    identity.repository.toLowerCase() !== runtime.repository.toLowerCase() ||
    identity.appId !== runtime.appId ||
    identity.installationId !== runtime.installationId ||
    !positiveInteger(identity.repositoryId)
  ) {
    throw new Error(
      'CI fix store initialization failed. Where: App identity. Saw: mint binding does not match the configured repository; wanted validated token outputs and the authoritative repository ID. Fix: use the canonical CI fix App token action.',
    )
  }

  const repository = await runtime.read<{
    readonly default_branch?: unknown
    readonly full_name?: unknown
    readonly id?: unknown
  }>(`/repos/${runtime.repository}`)
  if (
    repository['id'] !== identity.repositoryId ||
    repository['full_name'] !== runtime.repository ||
    typeof repository['default_branch'] !== 'string' ||
    repository['default_branch'].length === 0
  ) {
    throw new Error(
      'CI fix store initialization failed. Where: repository metadata. Saw: inconsistent repository identity or missing default branch; wanted the App-verified repository. Fix: verify the runtime repository context.',
    )
  }
  const defaultRef = await runtime.read<{ readonly object?: unknown }>(
    `/repos/${runtime.repository}/git/ref/heads/${encodeURIComponent(repository['default_branch'])}`,
  )
  const defaultObject = objectRecord(defaultRef['object'])
  const defaultSha = defaultObject['sha']
  if (!validGitSha(defaultSha)) {
    throw new Error(
      'CI fix store initialization failed. Where: default branch ref. Saw: missing commit SHA; wanted the current repository default-branch commit. Fix: restore the default branch ref.',
    )
  }

  const storeRefEndpoint = `/repos/${runtime.repository}/git/ref/heads/${encodeURIComponent(CI_FIX_STORE_BRANCH)}`
  let storeRef = await runtime.transport.request({
    endpoint: storeRefEndpoint,
    method: 'GET',
  })
  if (storeRef.status === 404) {
    const createRef = await runtime.transport.initializeBranch(defaultSha)
    if (createRef.status === 201) {
      storeRef = await runtime.transport.request({
        endpoint: storeRefEndpoint,
        method: 'GET',
      })
    } else if (createRef.status === 422) {
      storeRef = await runtime.transport.request({
        endpoint: storeRefEndpoint,
        method: 'GET',
      })
    } else {
      throw apiFailure('create store branch', createRef.status)
    }
  }
  if (storeRef.status !== 200) {
    throw apiFailure('read store branch', storeRef.status)
  }

  const contentEndpoint = `/repos/${runtime.repository}/contents/${encodePath(CI_FIX_STORE_PATH)}?ref=${encodeURIComponent(CI_FIX_STORE_BRANCH)}`
  const existing = await runtime.transport.request({
    endpoint: contentEndpoint,
    method: 'GET',
  })
  if (existing.status === 200) {
    validateExistingStore(existing.data)
    return { repositoryId: identity.repositoryId, status: 'exists' }
  }
  if (existing.status !== 404) {
    throw apiFailure('read store file', existing.status)
  }

  const snapshot = {
    schemaVersion: 1,
    revision: 1,
    control: {
      mode: 'stopped',
      epoch: 1,
      policyRevision: CI_FIX_STORE_POLICY_REVISION,
      actor: 'store-init',
      updatedAtMs: nowMs,
    },
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
  }
  const content = `${JSON.stringify(snapshot)}\n`
  if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES) {
    throw new Error('CI fix store initializer produced an oversized snapshot')
  }
  const created = await runtime.transport.request({
    body: {
      branch: CI_FIX_STORE_BRANCH,
      content: Buffer.from(content, 'utf8').toString('base64'),
      message: 'chore(ci): initialize CI fix observation state',
    },
    endpoint: `/repos/${runtime.repository}/contents/${encodePath(CI_FIX_STORE_PATH)}`,
    method: 'PUT',
  })
  if (created.status === 201 || created.status === 200) {
    return { repositoryId: identity.repositoryId, status: 'created' }
  }
  if (created.status === 409 || created.status === 422) {
    const raced = await runtime.transport.request({
      endpoint: contentEndpoint,
      method: 'GET',
    })
    if (raced.status === 200) {
      validateExistingStore(raced.data)
      return { repositoryId: identity.repositoryId, status: 'exists' }
    }
  }
  throw apiFailure('create store file', created.status)
}

export async function main(
  options: {
    argv?: readonly string[] | undefined
    runtime?: CiFixGithubRuntime | undefined
  } = {},
): Promise<ScriptResult> {
  parseArgs({
    args: [...(options.argv ?? getScriptArgs())],
    allowPositionals: false,
    strict: true,
    options: { json: { type: 'boolean', default: false } },
  })
  const runtime = options.runtime ?? createCiFixGithubRuntimeFromEnvironment()
  return {
    exitCode: 0,
    data: {
      initialization: await initializeCiFixStore(runtime),
      storeBranch: CI_FIX_STORE_BRANCH,
      storePath: CI_FIX_STORE_PATH,
    },
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'create the fixed CI fix state branch and snapshot when absent',
  help: 'Usage: pnpm run ci:fix:store:init --json\nCreates only the fixed stopped-control store. Existing valid state is preserved. Requires the scoped CI fix App token and its identity outputs.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

function validateExistingStore(value: unknown): void {
  const record = objectRecord(value)
  const encoded = record['content']
  const encoding = record['encoding']
  if (encoding !== 'base64' || typeof encoded !== 'string') {
    throw new Error(
      'CI fix store initialization failed. Where: existing store file. Saw: unsupported content encoding; wanted a base64 aggregate snapshot. Fix: inspect the fixed store path without overwriting it.',
    )
  }
  const bytes = Buffer.from(encoded.replace(/\s+/gu, ''), 'base64')
  if (bytes.byteLength > MAX_SNAPSHOT_BYTES) {
    throw new Error(
      'CI fix store initialization failed. Where: existing store file. Saw: snapshot exceeds the bounded size; wanted at most 256 KiB. Fix: inspect the fixed store path without overwriting it.',
    )
  }
  parseCiFixAggregateSnapshot(JSON.parse(bytes.toString('utf8')) as unknown)
}

function apiFailure(action: string, status: number): Error {
  return new Error(
    `CI fix store initialization failed. Where: ${action}. Saw: GitHub returned HTTP ${status}; wanted a successful fixed-path operation. Fix: verify the App contents permission and repository state.`,
  )
}

function encodePath(value: string): string {
  return value
    .split('/')
    .map(part => encodeURIComponent(part))
    .join('/')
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
