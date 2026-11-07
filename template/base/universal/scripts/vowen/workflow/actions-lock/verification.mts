import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { fetchGitHub } from '@fleet/lib-stable/github/request'
import { isValidVersion } from '@fleet/lib-stable/versions/parse'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import {
  ACTIONS_LOCK_PATH,
  trackedWorkflowFiles,
} from '../../check/workflow-actions-are-locked.mts'
import { checkWorkflowActionsLockCoverage } from '../../check/workflow-actions-are-locked.mts'
import { REPO_ROOT } from '../../paths.mts'
import { checkActionsLockCoverage } from './coverage.mts'
import { parseActionsLock } from './parse.mts'
import { discoverWorkflowSources } from './sources.mts'
import { verifyActionsLockRemoteCompositeGraph } from './remote-graph.mts'
import { readActionsLockBlobs } from './github.mts'
import type {
  ActionsLockBlob,
  ActionsLockBlobRequest,
  ActionsLockGraphQLResponse,
} from './github.mts'
import type { ActionsLockDependency } from './types.mts'
import { validateWorkflowPaths } from './actions-lock.mts'

const logger = getScriptLogger()
const API_ROOT = 'https://api.github.com'
const BATCH_SIZE = 40

export interface ActionsLockGitHubPinState {
  readonly owner: { readonly databaseId: number }
  readonly databaseId: number
  readonly commit?: { readonly oid: string } | null | undefined
  readonly tag?: { readonly oid: string } | null | undefined
  readonly head?: { readonly oid: string } | null | undefined
  readonly tagRef?:
    | { readonly compare?: { readonly status: string } | null | undefined }
    | null
    | undefined
  readonly branchRef?:
    | { readonly compare?: { readonly status: string } | null | undefined }
    | null
    | undefined
}

export interface ActionsLockGitHubReader {
  readonly query: (
    query: string,
    variables: Record<string, string>,
  ) => Promise<{
    readonly data?: Record<string, ActionsLockGitHubPinState | null> | undefined
    readonly errors?: ReadonlyArray<{ readonly message: string }> | undefined
  }>
  readonly readBlobs?:
    | ((
        requests: readonly ActionsLockBlobRequest[],
      ) => Promise<ReadonlyArray<ActionsLockBlob | undefined>>)
    | undefined
}

export interface ActionsLockVerificationResult {
  readonly errors: readonly string[]
  readonly mode: 'ci:local' | 'ci:remote'
  readonly verifiedWorkflows: readonly string[]
}

type DiscoveredWorkflowSources = ReturnType<typeof discoverWorkflowSources>

function normalizeDigest(commit: string): string {
  return commit.includes('-') ? commit.slice(commit.indexOf('-') + 1) : commit
}

function isFullCommitSha(ref: string): boolean {
  return /^[a-f\d]{40}$/iu.test(ref)
}

function isImmutableTag(ref: string): boolean {
  return isValidVersion(ref.replace(/^v/u, ''))
}

function closureDependencies(
  lock: ReturnType<typeof parseActionsLock>,
  workflowPath: string,
): ActionsLockDependency[] {
  const pending = [...(lock.workflows.get(workflowPath) ?? [])]
  const visited = new Set<string>()
  const dependencies: ActionsLockDependency[] = []
  while (pending.length > 0) {
    const key = pending.pop()!
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    const dependency = lock.dependencies.get(key)
    if (!dependency) {
      continue
    }
    dependencies.push(dependency)
    pending.push(...dependency.uses)
  }
  return dependencies
}

function buildPinQuery(dependencies: readonly ActionsLockDependency[]): {
  readonly query: string
  readonly variables: Record<string, string>
} {
  const variables: Record<string, string> = Object.create(null)
  const declarations: string[] = []
  const repositories: string[] = []
  for (let index = 0; index < dependencies.length; index += 1) {
    const dependency = dependencies[index]!
    const id = String(index)
    const immutableTag = isImmutableTag(dependency.ref)
    const fullSha = isFullCommitSha(dependency.ref)
    variables[`owner${id}`] = dependency.owner
    variables[`name${id}`] = dependency.repository
    variables[`sha${id}`] = normalizeDigest(dependency.commit)
    declarations.push(
      `$owner${id}: String!`,
      `$name${id}: String!`,
      `$sha${id}: GitObjectID!`,
    )
    let fields = `databaseId owner { databaseId } commit: object(oid: $sha${id}) { ... on Commit { oid } }`
    if (immutableTag) {
      variables[`tag${id}`] = `refs/tags/${dependency.ref}`
      variables[`tagExpression${id}`] = `${dependency.ref}^{commit}`
      declarations.push(`$tag${id}: String!`, `$tagExpression${id}: String!`)
      fields += ` tagRef: ref(qualifiedName: $tag${id}) { target { oid } } tag: object(expression: $tagExpression${id}) { ... on Commit { oid } }`
    } else if (!fullSha) {
      variables[`tag${id}`] = `refs/tags/${dependency.ref}`
      variables[`branch${id}`] = `refs/heads/${dependency.ref}`
      variables[`refExpression${id}`] = `${dependency.ref}^{commit}`
      variables[`headSha${id}`] = normalizeDigest(dependency.commit)
      declarations.push(
        `$tag${id}: String!`,
        `$branch${id}: String!`,
        `$refExpression${id}: String!`,
        `$headSha${id}: String!`,
      )
      fields += ` tagRef: ref(qualifiedName: $tag${id}) { compare(headRef: $headSha${id}) { status } } branchRef: ref(qualifiedName: $branch${id}) { compare(headRef: $headSha${id}) { status } } head: object(expression: $refExpression${id}) { ... on Commit { oid } }`
    }
    repositories.push(
      `p${id}: repository(owner: $owner${id}, name: $name${id}) { ${fields} }`,
    )
  }
  return {
    query: `query(${declarations.join(', ')}) { ${repositories.join(' ')} }`,
    variables,
  }
}

export function createActionsLockGitHubReader(
  token: string,
): ActionsLockGitHubReader {
  return {
    query: async (document, variables) => {
      const url = new URL(`${API_ROOT}/graphql`)
      url.searchParams.set('query', document)
      url.searchParams.set('variables', JSON.stringify(variables))
      return fetchGitHub<{
        readonly data?:
          | Record<string, ActionsLockGitHubPinState | null>
          | undefined
        readonly errors?:
          | ReadonlyArray<{ readonly message: string }>
          | undefined
      }>(url.toString(), { token })
    },
    async readBlobs(requests) {
      return readActionsLockBlobs({
        async executeGraphQL(document, variables) {
          const url = new URL(`${API_ROOT}/graphql`)
          url.searchParams.set('query', document)
          url.searchParams.set('variables', JSON.stringify(variables))
          return fetchGitHub<ActionsLockGraphQLResponse>(url.toString(), {
            token,
          })
        },
        requests,
      })
    },
  }
}

export async function verifyActionsLockRemotePins(config: {
  readonly dependencies: readonly ActionsLockDependency[]
  readonly reader: ActionsLockGitHubReader
}): Promise<string[]> {
  const errors: string[] = []
  for (let start = 0; start < config.dependencies.length; start += BATCH_SIZE) {
    const batch = config.dependencies.slice(start, start + BATCH_SIZE)
    const { query, variables } = buildPinQuery(batch)
    const response = await config.reader.query(query, variables)
    if (response.errors?.length) {
      throw new Error(response.errors.map(error => error.message).join('; '))
    }
    for (let index = 0; index < batch.length; index += 1) {
      const dependency = batch[index]!
      const state = response.data?.[`p${index}`]
      const error = verifyActionsLockPinState(dependency, state)
      if (error) {
        errors.push(error)
      }
    }
  }
  return errors
}

function verifyActionsLockPinState(
  dependency: ActionsLockDependency,
  state: ActionsLockGitHubPinState | null | undefined,
): string | undefined {
  if (!state) {
    return `${dependency.key}: repository is missing or not visible`
  }
  if (state.owner.databaseId !== dependency.ownerId) {
    return `${dependency.key}: owner identity changed`
  }
  if (state.databaseId !== dependency.repositoryId) {
    return `${dependency.key}: repository identity changed`
  }
  const commit = normalizeDigest(dependency.commit)
  if (state.commit?.oid?.toLowerCase() !== commit.toLowerCase()) {
    return `${dependency.key}: locked commit is no longer available`
  }
  if (isImmutableTag(dependency.ref)) {
    return verifyImmutableTagPin(dependency, state, commit)
  }
  if (isFullCommitSha(dependency.ref)) {
    return undefined
  }
  return verifyMutableRefPin(dependency, state)
}

function verifyImmutableTagPin(
  dependency: ActionsLockDependency,
  state: ActionsLockGitHubPinState,
  commit: string,
): string | undefined {
  if (state.tag?.oid?.toLowerCase() === commit.toLowerCase()) {
    return undefined
  }
  return `${dependency.key}: immutable tag no longer points to the locked commit`
}

function verifyMutableRefPin(
  dependency: ActionsLockDependency,
  state: ActionsLockGitHubPinState,
): string | undefined {
  const status =
    state.tagRef?.compare?.status ?? state.branchRef?.compare?.status
  if (!state.head || !status) {
    return `${dependency.key}: mutable ref is missing or could not be checked`
  }
  if (['BEHIND', 'IDENTICAL'].includes(status.toUpperCase())) {
    return undefined
  }
  return `${dependency.key}: locked commit is no longer in the mutable ref history`
}

export async function verifyActionsLock(config: {
  readonly mode: 'ci:local' | 'ci:remote'
  readonly repositoryRoot: string
  readonly workflowPaths?: readonly string[] | undefined
  readonly reader?: ActionsLockGitHubReader | undefined
}): Promise<ActionsLockVerificationResult> {
  const lockPath = path.join(config.repositoryRoot, ACTIONS_LOCK_PATH)
  if (!existsSync(lockPath)) {
    throw new Error(
      `${ACTIONS_LOCK_PATH} is required for explicit lock verification`,
    )
  }
  const tracked = new Set(trackedWorkflowFiles(config.repositoryRoot))
  const lock = parseActionsLock(readFileSync(lockPath, 'utf8'), 'github.com')
  const workflowPaths = config.workflowPaths?.length
    ? [...config.workflowPaths]
    : [...lock.workflows.keys()].toSorted()
  validateWorkflowPaths(workflowPaths)
  for (const workflowPath of workflowPaths) {
    if (!tracked.has(workflowPath)) {
      throw new Error(`${workflowPath} is not a tracked workflow`)
    }
    if (!lock.workflows.has(workflowPath)) {
      throw new Error(`${workflowPath} is not enrolled in actions.lock`)
    }
  }
  const coverage = checkWorkflowActionsLockCoverage({
    repositoryRoot: config.repositoryRoot,
  })
  const errors = [...coverage.findings]
  const discoveredSources = discoverAndCheckWorkflowSources(
    config.repositoryRoot,
    lock,
    workflowPaths,
    errors,
  )
  if (config.mode === 'ci:remote' && errors.length === 0) {
    errors.push(
      ...(await verifyRemoteActionsLock(
        lock,
        workflowPaths,
        discoveredSources,
        config.reader,
      )),
    )
  }
  return {
    errors: errors.toSorted(),
    mode: config.mode,
    verifiedWorkflows: workflowPaths,
  }
}

function discoverAndCheckWorkflowSources(
  repositoryRoot: string,
  lock: ReturnType<typeof parseActionsLock>,
  workflowPaths: readonly string[],
  errors: string[],
): Map<string, DiscoveredWorkflowSources> {
  const discovered = new Map<string, DiscoveredWorkflowSources>()
  for (let i = 0, { length } = workflowPaths; i < length; i += 1) {
    const workflowPath = workflowPaths[i]!
    const sources = discoverWorkflowSources(repositoryRoot, workflowPath)
    discovered.set(workflowPath, sources)
    const result = checkActionsLockCoverage(
      lock,
      workflowPath,
      sources.sources.map(source => source.raw),
    )
    if (!result.covered) {
      errors.push(
        `${workflowPath}: ${result.error ?? result.missing.join(', ')}`,
      )
    }
  }
  return discovered
}

async function verifyRemoteActionsLock(
  lock: ReturnType<typeof parseActionsLock>,
  workflowPaths: readonly string[],
  discovered: ReadonlyMap<string, DiscoveredWorkflowSources>,
  reader: ActionsLockGitHubReader | undefined,
): Promise<string[]> {
  if (!reader) {
    throw new Error('Remote verification requires a GitHub reader')
  }
  if (!reader.readBlobs) {
    throw new Error('Remote verification requires a GitHub manifest reader')
  }
  const dependencies = new Map<string, ActionsLockDependency>()
  for (let i = 0, { length } = workflowPaths; i < length; i += 1) {
    const workflowPath = workflowPaths[i]!
    for (const dependency of closureDependencies(lock, workflowPath)) {
      dependencies.set(dependency.key, dependency)
    }
  }
  const errors = await verifyActionsLockRemotePins({
    dependencies: [...dependencies.values()],
    reader,
  })
  const allWorkflows =
    workflowPaths.length === lock.workflows.size &&
    [...lock.workflows.keys()].every(workflow =>
      workflowPaths.includes(workflow),
    )
  const sources = workflowPaths.flatMap(workflowPath =>
    (discovered.get(workflowPath)?.sources ?? []).map(source => ({
      __proto__: null,
      workflowPath,
      source,
    })),
  )
  errors.push(
    ...(await verifyActionsLockRemoteCompositeGraph({
      lock,
      sources,
      reader: { readBlobs: reader.readBlobs },
      compareExtraEdges: allWorkflows,
    })),
  )
  return errors
}

export async function verifyActionsLockCommand(
  mode: 'ci:local' | 'ci:remote',
): Promise<void> {
  const { positionals, values } = parseArgs({
    args: getScriptArgs(),
    options: { json: { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  })
  const token =
    mode === 'ci:remote' ? getEnvValue('GH_TOKEN')?.trim() : undefined
  if (mode === 'ci:remote' && !token) {
    throw new Error('GH_TOKEN is required for remote actions.lock verification')
  }
  const result = await verifyActionsLock({
    mode,
    repositoryRoot: REPO_ROOT,
    workflowPaths: positionals,
    ...(token ? { reader: createActionsLockGitHubReader(token) } : {}),
  })
  if (values.json) {
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else if (result.errors.length > 0) {
    for (const error of result.errors) {
      logger.fail(error)
    }
    process.exitCode = 1
  } else {
    logger.success(
      `Verified ${result.verifiedWorkflows.length} workflow(s) ${mode === 'ci:remote' ? 'against GitHub' : 'locally'}.`,
    )
  }
}
