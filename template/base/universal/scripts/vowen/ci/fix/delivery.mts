import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { listCiJobsViaApi, listCiRunsViaApi, readCiRunViaApi } from './api.mts'
export { listCiRunsViaApi } from './api.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import process from 'node:process'

import { commitStagedGithubChanges } from '../../github/commit.mts'
import { createBranchRef, updateBranchRef } from '../../lib/github-git-refs.mts'
import { REPO_ROOT } from '../../paths.mts'
import {
  readCiFixDeliveryReceipt,
  readCiFixGeneratedArtifacts,
  writeCiFixDeliveryReceipt,
} from './receipt.mts'
import { readCiFixSnapshot as readSnapshot } from './snapshot.mts'
import type { CiFixSnapshot } from './snapshot.mts'
import {
  assertCiFixSource,
  assertPendingCiFixRemote,
  stageCiFixSnapshot,
} from './source.mts'
import {
  readPassingExactCiRun as readPassingExactCiRunInternal,
  waitForExactCiRun as waitForExactCiRunInternal,
} from './wait.mts'
import type { CiRunDeps, CiRunWaitConfig } from './wait.mts'

import type { CiFixReceipt } from './run.mts'

interface CommandResult {
  readonly code: number
  readonly stdout: string
}

interface CommandOptions {
  readonly token?: string | undefined
}

export interface CiFixDeliveryDeps {
  readonly commit: typeof commitStagedGithubChanges
  readonly createRef: typeof createBranchRef
  readonly listCiRuns: CiRunDeps['listCiRuns']
  readonly readCiRun: CiRunDeps['readCiRun']
  readonly listCiJobs: CiRunDeps['listCiJobs']
  readonly now?: CiRunDeps['now'] | undefined
  readonly run: (
    command: string,
    args: readonly string[],
    options?: CommandOptions | undefined,
  ) => Promise<CommandResult>
  readonly sleep: (milliseconds: number) => Promise<void>
  readonly updateRef: typeof updateBranchRef
}

export interface CiFixDeliveryConfig {
  readonly apiUrl?: string | undefined
  readonly branch: string
  readonly defaultBranch: string
  readonly repo: string
  readonly runId: string
  readonly serverUrl?: string | undefined
  readonly monitorToken: string
  readonly prToken?: string | undefined
  readonly writeToken: string
  readonly writeRole: 'pr-branch' | 'release'
  readonly requiredJobs?: readonly string[] | undefined
}

export type { CiFixSnapshot } from './snapshot.mts'
export { assertPendingCiFixRemote } from './source.mts'

const defaultDeps: CiFixDeliveryDeps = {
  commit: commitStagedGithubChanges,
  createRef: createBranchRef,
  listCiJobs: listCiJobsViaApi,
  listCiRuns: listCiRunsViaApi,
  readCiRun: readCiRunViaApi,
  async run(command, args, config) {
    const options = { __proto__: null, ...config }
    const result = await spawn(command, [...args], {
      cwd: REPO_ROOT,
      ...(options?.token
        ? { env: { ...process.env, GH_TOKEN: options.token } }
        : {}),
      stdioString: true,
      throws: false,
    })
    return {
      __proto__: null,
      code: result.code,
      stdout: String(result.stdout ?? ''),
    }
  },
  sleep: milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
  updateRef: updateBranchRef,
}

export async function waitForExactCiRun(
  config: Omit<CiRunWaitConfig, 'deps'> & {
    readonly deps?: CiRunDeps | undefined
  },
): Promise<number> {
  return waitForExactCiRunInternal({
    ...config,
    deps: config.deps ?? defaultDeps,
  })
}

export async function readPassingExactCiRun(
  config: Omit<CiRunWaitConfig, 'attempts' | 'timeoutMs' | 'runId' | 'deps'>,
): Promise<number> {
  return readPassingExactCiRunInternal({ ...config, deps: defaultDeps })
}

function monitorCiFixRun(
  config: CiRunWaitConfig,
  onProgress: CiRunWaitConfig['onProgress'],
): Promise<number> {
  return waitForExactCiRun({ ...config, onProgress })
}

export async function readCiFixSnapshot(
  options: {
    readonly deps?: Pick<CiFixDeliveryDeps, 'run'> | undefined
    readonly generatedArtifacts?: readonly string[] | undefined
  } = {},
): Promise<CiFixSnapshot> {
  const deps = options.deps ?? defaultDeps
  return readSnapshot(deps.run, {
    generatedArtifacts: options.generatedArtifacts,
  })
}

export function readPendingCiFixDelivery(
  diagnosticsPath: string,
  config: Pick<CiFixDeliveryConfig, 'branch' | 'repo'>,
  snapshot: Pick<CiFixSnapshot, 'id'>,
) {
  const pending = readCiFixDeliveryReceipt(diagnosticsPath)
  if (
    pending?.repo !== config.repo ||
    pending.sourceBranch !== config.branch ||
    pending.snapshot !== snapshot.id ||
    !/^[a-f\d]{40}$/u.test(pending.pushedSha)
  ) {
    return undefined
  }
  return pending
}

function ciFixDestination(config: CiFixDeliveryConfig): string {
  const direct = config.branch === config.defaultBranch
  const destination = direct
    ? config.branch
    : `ci-fix/${config.branch}-${config.runId}`
  if (direct) {
    if (
      config.writeRole !== 'release' ||
      destination !== config.defaultBranch
    ) {
      throw new Error(
        'CI delivery blocked. Where: default-branch write. Saw: a non-Release role or a destination other than the exact default branch; wanted the Release App scoped to the default ref. Fix: dispatch the default-branch CI fix without a branch override.',
      )
    }
    return destination
  }
  if (
    config.writeRole !== 'pr-branch' ||
    config.branch === config.defaultBranch ||
    destination === config.defaultBranch ||
    !destination.startsWith(`ci-fix/${config.branch}-`)
  ) {
    throw new Error(
      'CI delivery blocked. Where: repair-branch write. Saw: a Release role, the default branch, or an unowned destination; wanted the PR App scoped to the generated ci-fix branch. Fix: dispatch an explicit non-default repair branch.',
    )
  }
  return destination
}

async function publishCiFixCommit(
  config: CiFixDeliveryConfig,
  destination: string,
  sha: string,
  deps: CiFixDeliveryDeps,
  persisted: () => void,
): Promise<void> {
  if (destination === config.defaultBranch) {
    await deps.updateRef({
      apiUrl: config.apiUrl,
      branch: destination,
      repo: config.repo,
      sha,
      token: config.writeToken,
    })
    persisted()
    return
  }
  if (!config.prToken) {
    throw new Error(
      `CI delivery blocked. Where: pull request for ${destination}. Saw: missing PR App token; wanted a token scoped to pull request mutations. Fix: mint the PR App token for explicit non-default repair.`,
    )
  }
  await deps.createRef({
    apiUrl: config.apiUrl,
    branch: destination,
    repo: config.repo,
    sha,
    token: config.writeToken,
  })
  persisted()
  const opened = await deps.run(
    'gh',
    [
      'pr',
      'create',
      '--repo',
      config.repo,
      '--base',
      config.branch,
      '--head',
      destination,
      '--title',
      'fix(ci): repair gates',
      '--body',
      'Repairs the failed CI gates and verifies the affected test scope.',
    ],
    { token: config.prToken },
  )
  if (opened.code !== 0) {
    throw new Error(
      `CI delivery failed. Where: pull request creation. Saw: gh exited ${opened.code}; wanted a repair pull request. Fix: inspect the pushed branch and retry creation.`,
    )
  }
}

async function ensureCiFixPullRequest(
  config: CiFixDeliveryConfig,
  destination: string,
  deps: Pick<CiFixDeliveryDeps, 'run'>,
): Promise<void> {
  if (destination === config.defaultBranch) {
    return
  }
  if (!config.prToken) {
    throw new Error(
      'CI delivery blocked. Where: repair pull request. Saw: missing PR App token; wanted PR mutation authority. Fix: mint the PR App token.',
    )
  }
  const existing = await deps.run(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      config.repo,
      '--head',
      destination,
      '--base',
      config.branch,
      '--state',
      'open',
      '--json',
      'number',
    ],
    { token: config.prToken },
  )
  if (existing.code !== 0) {
    throw new Error(
      `CI delivery failed. Where: repair pull request lookup. Saw: gh exited ${existing.code}; wanted the open repair pull request list. Fix: inspect GitHub access and retry delivery.`,
    )
  }
  let pullRequests: unknown
  try {
    pullRequests = JSON.parse(existing.stdout)
  } catch {
    throw new Error(
      'CI delivery failed. Where: repair pull request lookup. Saw: invalid JSON; wanted an open repair pull request list. Fix: inspect GitHub access and retry delivery.',
    )
  }
  if (!Array.isArray(pullRequests)) {
    throw new Error(
      'CI delivery failed. Where: repair pull request lookup. Saw: a non-list response; wanted an open repair pull request list. Fix: inspect GitHub access and retry delivery.',
    )
  }
  if (pullRequests.length > 0) {
    return
  }
  const opened = await deps.run(
    'gh',
    [
      'pr',
      'create',
      '--repo',
      config.repo,
      '--base',
      config.branch,
      '--head',
      destination,
      '--title',
      'fix(ci): repair gates',
      '--body',
      'Repairs the failed CI gates and verifies the affected test scope.',
    ],
    { token: config.prToken },
  )
  if (opened.code !== 0) {
    throw new Error(
      `CI delivery failed. Where: pull request creation. Saw: gh exited ${opened.code}; wanted a repair pull request. Fix: inspect the pushed branch and retry creation.`,
    )
  }
}

async function monitorPublishedCiFix(
  config: CiFixDeliveryConfig,
  receipt: CiFixReceipt,
  destination: string,
  pushedSha: string,
  snapshot: string,
  deps: CiFixDeliveryDeps,
  runId?: number | undefined,
  onProgress?: CiRunWaitConfig['onProgress'] | undefined,
): Promise<number> {
  function persist(selectedRunId?: number | undefined): void {
    writeCiFixDeliveryReceipt(receipt.diagnosticsPath, {
      destination,
      pushedSha,
      repo: config.repo,
      sourceBranch: config.branch,
      snapshot,
      ...(selectedRunId === undefined ? {} : { runId: selectedRunId }),
    })
  }
  persist(runId)
  await ensureCiFixPullRequest(config, destination, deps)
  return monitorCiFixRun(
    {
      branch: destination,
      deps,
      expectedEvent:
        destination === config.defaultBranch ? 'push' : 'pull_request',
      monitorToken: config.monitorToken,
      ...(config.requiredJobs ? { requiredJobs: config.requiredJobs } : {}),
      repo: config.repo,
      ...(runId === undefined ? {} : { runId }),
      sha: pushedSha,
      onRunSelected: persist,
    },
    onProgress,
  )
}

export async function deliverCiFix(
  config: CiFixDeliveryConfig,
  receipt: CiFixReceipt,
  options: {
    readonly deps?: CiFixDeliveryDeps | undefined
    readonly onProgress?: CiRunWaitConfig['onProgress'] | undefined
  } = {},
): Promise<{
  readonly changedFiles: readonly string[]
  readonly revision: string
  readonly runId: number
}> {
  const deps = options.deps ?? defaultDeps
  if (receipt.exitCode !== 0) {
    throw new Error(
      'CI delivery blocked. Where: local receipt. Saw: failed phases; wanted all phases green. Fix: repair the local failure before delivery.',
    )
  }
  const generatedArtifacts = readCiFixGeneratedArtifacts(receipt.repair)
  const snapshot = await readCiFixSnapshot({
    deps,
    ...(generatedArtifacts ? { generatedArtifacts } : {}),
  })
  if (!receipt.verifiedSnapshot || receipt.verifiedSnapshot !== snapshot.id) {
    throw new Error(
      'CI delivery blocked. Where: verified repair bytes. Saw: the worktree changed after tests; wanted the exact tested snapshot. Fix: preserve concurrent work and restart the repair in an isolated checkout.',
    )
  }
  const { changedFiles } = snapshot
  const pending = readPendingCiFixDelivery(
    receipt.diagnosticsPath,
    config,
    snapshot,
  )
  if (pending) {
    await assertPendingCiFixRemote(config, pending, deps)
    const runId = await monitorPublishedCiFix(
      config,
      receipt,
      pending.destination,
      pending.pushedSha,
      snapshot.id,
      deps,
      pending.runId,
      options.onProgress,
    )
    return { changedFiles, revision: pending.pushedSha, runId }
  }
  const destination = ciFixDestination(config)
  const parentSha = await assertCiFixSource(config, deps)
  const workflowFiles = snapshot.deliverableFiles.filter(changedFile => {
    const normalized = normalizePath(changedFile)
    return (
      normalized === '.github/workflows' ||
      normalized.startsWith('.github/workflows/')
    )
  })
  if (workflowFiles.length > 0) {
    throw new Error(
      `CI delivery blocked. Where: automated repair. Saw: workflow-file changes (${workflowFiles.join(', ')}); wanted a code-only delta supported by the selected App profile. Fix: land the workflow repair through the signed local-main or canonical cascade route.`,
    )
  }
  if (snapshot.deliverableFiles.length === 0) {
    const runId = await monitorCiFixRun(
      {
        branch: config.branch,
        expectedEvent:
          config.branch === config.defaultBranch ? 'push' : 'pull_request',
        ...(config.requiredJobs ? { requiredJobs: config.requiredJobs } : {}),
        repo: config.repo,
        sha: parentSha,
        monitorToken: config.monitorToken,
        deps,
      },
      options.onProgress,
    )
    return { changedFiles, revision: parentSha, runId }
  }
  const verifiedEntries = await stageCiFixSnapshot(
    snapshot,
    generatedArtifacts,
    receipt.verifiedSnapshot,
    deps,
  )
  const committed = await deps.commit({
    apiUrl: config.apiUrl,
    branch: config.branch,
    cwd: REPO_ROOT,
    message: 'fix(ci): repair gates',
    parent: parentSha,
    repo: config.repo,
    serverUrl: config.serverUrl,
    token: config.writeToken,
    verifiedEntries,
  })
  if (!committed.changed) {
    const runId = await monitorCiFixRun(
      {
        branch: config.branch,
        expectedEvent:
          config.branch === config.defaultBranch ? 'push' : 'pull_request',
        ...(config.requiredJobs ? { requiredJobs: config.requiredJobs } : {}),
        repo: config.repo,
        sha: committed.sha,
        monitorToken: config.monitorToken,
        deps,
      },
      options.onProgress,
    )
    return { changedFiles, revision: committed.sha, runId }
  }
  await publishCiFixCommit(config, destination, committed.sha, deps, () =>
    writeCiFixDeliveryReceipt(receipt.diagnosticsPath, {
      destination,
      pushedSha: committed.sha,
      repo: config.repo,
      sourceBranch: config.branch,
      snapshot: snapshot.id,
    }),
  )
  const runId = await monitorPublishedCiFix(
    config,
    receipt,
    destination,
    committed.sha,
    snapshot.id,
    deps,
  )
  return { changedFiles, revision: committed.sha, runId }
}

function readCiFixDeliveryIdentity() {
  const repo = getEnvValue('GITHUB_REPOSITORY') ?? ''
  const defaultBranch = getEnvValue('DEFAULT_BRANCH') ?? ''
  const monitorToken = getEnvValue('CI_FIX_MONITOR_TOKEN') ?? ''
  const prToken = getEnvValue('CI_FIX_PR_TOKEN') ?? ''
  const prBranchToken = getEnvValue('CI_FIX_PR_BRANCH_TOKEN') ?? ''
  const releaseToken = getEnvValue('CI_FIX_RELEASE_TOKEN') ?? ''
  if (!repo || !defaultBranch || !monitorToken) {
    throw new Error(
      'CI delivery blocked. Where: workflow identity. Saw: missing repository, default branch, or App token; wanted the ci:fix delivery environment. Fix: run through the ci:fix workflow or provide its App credentials.',
    )
  }
  return {
    __proto__: null,
    defaultBranch,
    monitorToken,
    prBranchToken,
    prToken,
    releaseToken,
    repo,
  }
}

export function ciFixDeliveryConfig(branch: string): CiFixDeliveryConfig {
  const identity = readCiFixDeliveryIdentity()
  const { defaultBranch, monitorToken, prToken, repo } = identity
  const direct = branch === defaultBranch
  const writeToken = direct ? identity.releaseToken : identity.prBranchToken
  if (!writeToken || (!direct && !prToken)) {
    throw new Error(
      'CI delivery blocked. Where: workflow identity. Saw: missing repository, default branch, or App token; wanted the ci:fix delivery environment. Fix: run through the ci:fix workflow or provide its App credentials.',
    )
  }
  return {
    apiUrl: getEnvValue('GITHUB_API_URL'),
    branch,
    defaultBranch,
    monitorToken,
    ...(prToken ? { prToken } : {}),
    repo,
    runId: getEnvValue('GITHUB_RUN_ID') ?? String(Date.now()),
    serverUrl: getEnvValue('GITHUB_SERVER_URL'),
    writeToken,
    writeRole: direct ? 'release' : 'pr-branch',
  }
}
