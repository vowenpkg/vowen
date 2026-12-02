import process from 'node:process'

import { loadVowenConfig } from '../../../../paths.mts'
import type {
  CiFixGithubIdentity,
  CiFixGithubResponse,
  CiFixGithubStoreConfig,
  CiFixGithubTransport,
} from './types.mts'

export const CI_FIX_STORE_BRANCH = 'vowen-ci-fix-state'
export const CI_FIX_STORE_PATH = 'ci-fix/snapshot.json'
export const CI_FIX_STORE_POLICY_REVISION = 'ci-fix-observation-v1'

export type CiFixRuntimeMethod = 'GET' | 'POST' | 'PUT'

export interface CiFixRuntimeRequest {
  readonly method: CiFixRuntimeMethod
  readonly endpoint: string
  readonly body?: unknown | undefined
}

export interface CiFixGithubRuntimeTransport extends CiFixGithubTransport {
  initializeBranch(defaultSha: string): Promise<CiFixGithubResponse>
  request(request: CiFixRuntimeRequest): Promise<CiFixGithubResponse>
}

export interface CiFixGithubRuntime {
  readonly appId: number
  readonly installationId: number
  readonly read: <T>(endpoint: string) => Promise<T>
  readonly repository: string
  readonly storeConfig: (repositoryId: number) => CiFixGithubStoreConfig
  readonly transport: CiFixGithubRuntimeTransport
}

export interface CiFixGithubRuntimeConfig {
  readonly appId: number
  readonly appToken: string
  readonly installationId: number
  readonly readToken: string
  readonly repository: string
  readonly expectedAppId: number
  readonly expectedInstallationId: number
  readonly expectedRepositoryId: number
}

export interface CiFixGithubRuntimeDependencies {
  readonly fetch: typeof fetch
}

const API_BASE = 'https://api.github.com'
const REQUEST_TIMEOUT_MS = 20_000

const defaultDependencies: CiFixGithubRuntimeDependencies = {
  fetch,
}

export function createCiFixGithubRuntime(
  config: CiFixGithubRuntimeConfig,
  dependencies: CiFixGithubRuntimeDependencies = defaultDependencies,
): CiFixGithubRuntime {
  validateConfig(config)
  if (
    config.appId !== config.expectedAppId ||
    config.installationId !== config.expectedInstallationId
  ) {
    throw new Error('CI fix App identity does not match github.ciFix')
  }
  const stableConfig = { ...config }
  let identityPromise: Promise<CiFixGithubIdentity> | undefined
  let learnedStoreCommitSha: string | undefined

  async function callApi(
    method: CiFixRuntimeMethod,
    endpoint: string,
    body?: unknown,
  ): Promise<CiFixGithubResponse> {
    const response = await dependencies.fetch(`${API_BASE}${endpoint}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${stableConfig.appToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    return { data: await responseData(response), status: response.status }
  }

  async function identity(): Promise<CiFixGithubIdentity> {
    identityPromise ??= readStoreIdentity()
    return identityPromise
  }

  async function readStoreIdentity(): Promise<CiFixGithubIdentity> {
    const response = await callApi('GET', `/repos/${stableConfig.repository}`)
    const record = objectRecord(response.data)
    if (
      response.status !== 200 ||
      record['full_name'] !== stableConfig.repository ||
      record['id'] !== stableConfig.expectedRepositoryId
    ) {
      throw new Error(
        'CI fix store identity failed. Where: GitHub repository API. Saw: repository identity does not match github.ciFix; wanted the configured repository ID. Fix: verify the workflow repository and member config.',
      )
    }
    return {
      appId: stableConfig.appId,
      installationId: stableConfig.installationId,
      repository: stableConfig.repository,
      repositoryId: record['id'] as number,
    }
  }

  async function read<T>(endpoint: string): Promise<T> {
    validateReadEndpoint(endpoint, stableConfig.repository)
    const response = await dependencies.fetch(`${API_BASE}${endpoint}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${stableConfig.readToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok)
      throw new Error(`GitHub API returned HTTP ${response.status}`)
    return (await response.json()) as T
  }

  const transport: CiFixGithubRuntimeTransport = {
    identity,
    async initializeBranch(defaultSha) {
      if (!validGitSha(defaultSha)) throw new TypeError('Invalid default SHA')
      await identity()
      return callApi('POST', `/repos/${stableConfig.repository}/git/refs`, {
        ref: `refs/heads/${CI_FIX_STORE_BRANCH}`,
        sha: defaultSha,
      })
    },
    async request(request) {
      const refEndpoint = `/repos/${stableConfig.repository}/git/ref/heads/${CI_FIX_STORE_BRANCH}`
      validateStoreRequest(
        request,
        stableConfig.repository,
        learnedStoreCommitSha,
      )
      const response = await callApi(
        request.method,
        request.endpoint,
        request.body,
      )
      if (request.method === 'GET' && request.endpoint === refEndpoint) {
        const record = objectRecord(response.data)
        const object = objectRecord(record['object'])
        if (
          response.status === 200 &&
          record['ref'] === `refs/heads/${CI_FIX_STORE_BRANCH}` &&
          validGitSha(object['sha'])
        ) {
          learnedStoreCommitSha = object['sha']
        }
      }
      return response
    },
  }

  return {
    appId: stableConfig.appId,
    installationId: stableConfig.installationId,
    read,
    repository: stableConfig.repository,
    storeConfig(repositoryId) {
      if (repositoryId !== stableConfig.expectedRepositoryId) {
        throw new TypeError('CI fix store repository ID does not match config')
      }
      return {
        branch: CI_FIX_STORE_BRANCH,
        controllerAppId: stableConfig.appId,
        controllerInstallationId: stableConfig.installationId,
        path: CI_FIX_STORE_PATH,
        repository: stableConfig.repository,
        repositoryId,
      }
    },
    transport,
  }
}

export function createCiFixGithubRuntimeFromEnvironment(): CiFixGithubRuntime {
  const repository = requiredEnvironment('GITHUB_REPOSITORY')
  const configured = loadVowenConfig()?.value['github'] as
    | {
        ciFix?: {
          mode?: unknown
          repositoryId?: unknown
          controllerAppId?: unknown
          controllerInstallationId?: unknown
        }
      }
    | undefined
  const ciFix = configured?.ciFix
  if (
    ciFix?.mode !== 'observe' ||
    !positiveInteger(ciFix.repositoryId) ||
    !positiveInteger(ciFix.controllerAppId) ||
    !positiveInteger(ciFix.controllerInstallationId)
  ) {
    throw new Error(
      'CI fix observation is disabled: github.ciFix is absent or invalid',
    )
  }
  return createCiFixGithubRuntime({
    appId: positiveEnvironment('CI_FIX_STORE_APP_ID'),
    appToken: requiredEnvironment('CI_FIX_STORE_TOKEN'),
    expectedAppId: ciFix.controllerAppId,
    expectedInstallationId: ciFix.controllerInstallationId,
    expectedRepositoryId: ciFix.repositoryId,
    installationId: positiveEnvironment('CI_FIX_STORE_INSTALLATION_ID'),
    readToken: requiredEnvironment('GITHUB_TOKEN'),
    repository,
  })
}

function validateConfig(config: CiFixGithubRuntimeConfig): void {
  if (
    typeof config !== 'object' ||
    config === null ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9-]+$/u.test(config.repository) ||
    !positiveInteger(config.appId) ||
    !positiveInteger(config.installationId) ||
    !positiveInteger(config.expectedAppId) ||
    !positiveInteger(config.expectedInstallationId) ||
    !positiveInteger(config.expectedRepositoryId) ||
    typeof config.appToken !== 'string' ||
    config.appToken.length === 0 ||
    typeof config.readToken !== 'string' ||
    config.readToken.length === 0
  ) {
    throw new TypeError('CI fix GitHub runtime configuration is invalid')
  }
}

function validateReadEndpoint(endpoint: string, repository: string): void {
  if (
    endpoint !== `/repos/${repository}` &&
    !endpoint.startsWith(`/repos/${repository}/actions/runs/`) &&
    !endpoint.startsWith(`/repos/${repository}/git/ref/heads/`)
  ) {
    throw new TypeError('CI fix read endpoint is outside the observation API')
  }
}

function validateStoreRequest(
  request: CiFixRuntimeRequest,
  repository: string,
  learnedCommitSha: string | undefined,
): void {
  const contentPath = `/repos/${repository}/contents/${CI_FIX_STORE_PATH}`
  const refPath = `/repos/${repository}/git/ref/heads/${CI_FIX_STORE_BRANCH}`
  if (request.endpoint === refPath && request.method === 'GET') return
  if (
    request.endpoint ===
      `${contentPath}?ref=${encodeURIComponent(CI_FIX_STORE_BRANCH)}` &&
    request.method === 'GET'
  )
    return
  if (
    learnedCommitSha !== undefined &&
    request.endpoint === `${contentPath}?ref=${learnedCommitSha}` &&
    request.method === 'GET'
  )
    return
  if (request.endpoint === contentPath && request.method === 'PUT') {
    const body = objectRecord(request.body)
    if (body['branch'] === CI_FIX_STORE_BRANCH) return
  }
  throw new TypeError(
    'CI fix store request is outside the fixed branch and path',
  )
}

function objectRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return Object.create(null) as Record<string, unknown>
}

async function responseData(response: Response): Promise<unknown> {
  const body = await response.text()
  return body.length === 0 ? undefined : JSON.parse(body)
}

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function validGitSha(value: unknown): value is string {
  return (
    typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(value)
  )
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`CI fix observer requires ${name}`)
  return value
}

function positiveEnvironment(name: string): number {
  const value = Number(requiredEnvironment(name))
  if (!positiveInteger(value))
    throw new Error(`CI fix observer requires valid ${name}`)
  return value
}
