import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  captureRepositoryAdminCredential,
  readOrganizationAdminAccess,
  rememberRepositoryAdminAccess,
} from '../access.mts'
import {
  readAdminPushEnterpriseExemptions,
  readAdminPushRulesetList,
  verifyAdminPushProtection,
} from './protection.mts'
import type { VerifyAdminPushProtectionOptions } from './protection.mts'

export interface GhApiResponse {
  body: string
  headers: Record<string, string>
  status: number
}

export interface GhApiRunner {
  (
    args: readonly string[],
    input?: string,
  ): {
    status: number | null
    stdout: string
    stderr: string
  }
}

export interface AsyncGhApiRunner {
  (
    args: readonly string[],
    input?: string,
  ): ReturnType<GhApiRunner> | Promise<ReturnType<GhApiRunner>>
}

export interface AdminPushRepository {
  enterpriseExemptions?: { audit: boolean; review: boolean } | undefined
  enterpriseAdmin?: boolean | undefined
  admin: boolean
  branch: string
  host: string
  owner: string
  properties: Record<string, string | null>
  organizationAdmin?: boolean | undefined
  repositoryAdmin?: boolean | undefined
  repo: string
  visibility: 'internal' | 'private' | 'public'
}

export interface PreparedAdminPushRepository {
  readonly repository: AdminPushRepository
  readonly rulesetList: GhApiResponse
}

export interface AdminPushGithubOptions {
  allowEmptySuccess?: boolean | undefined
  input?: string | undefined
  readVisibility?: RepositoryVisibilityReader | undefined
  runGh?: GhApiRunner | undefined
}

export type RepositoryVisibility = 'internal' | 'private' | 'public'

export type RepositoryVisibilityReader = (
  host: string,
  owner: string,
  repo: string,
) => RepositoryVisibility

export interface VerifyAdminPushPullRequestRuleOptions {
  protection?: VerifyAdminPushProtectionOptions | undefined
  github?: AsyncAdminPushGithubOptions | undefined
  prefetchedList?: GhApiResponse | undefined
}

export interface AsyncAdminPushGithubOptions extends Omit<
  AdminPushGithubOptions,
  'runGh'
> {
  runGh?: AsyncGhApiRunner | undefined
}

export class AdminPushGithubError extends Error {
  readonly headers: Record<string, string>
  readonly status: number

  constructor(
    message: string,
    status: number,
    headers: Record<string, string>,
  ) {
    super(message)
    this.name = 'AdminPushGithubError'
    this.headers = headers
    this.status = status
  }
}

function defaultGhRunner(
  args: readonly string[],
  input?: string | undefined,
  environment = safeProcessEnv(),
): ReturnType<GhApiRunner> {
  const result = spawnSync('gh', [...args], {
    encoding: 'utf8',
    env: { ...environment, GH_PROMPT_DISABLED: '1' },
    ...(input === undefined ? {} : { input }),
  })
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  }
}

async function defaultGhRunnerAsync(
  args: readonly string[],
  input?: string | undefined,
  environment = safeProcessEnv(),
): Promise<ReturnType<GhApiRunner>> {
  try {
    const result = await spawn('gh', [...args], {
      stdioString: true,
      env: { ...environment, GH_PROMPT_DISABLED: '1' },
      timeout: 30_000,
      throws: false,
      ...(input === undefined ? {} : { input }),
    })
    return {
      status: result.code,
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
    }
  } catch (error) {
    const failure = error as {
      code?: number | undefined
      stderr?: unknown | undefined
      stdout?: unknown | undefined
    }
    return {
      status: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? error),
    }
  }
}

function readRepositoryVisibility(
  host: string,
  owner: string,
  repo: string,
): RepositoryVisibility {
  const url = `https://${host}/${owner}/${repo}`
  const result = spawnSync(
    'curl',
    [
      '--disable',
      '--silent',
      '--show-error',
      '--head',
      '--location',
      '--max-time',
      '15',
      '--write-out',
      '\\n%{http_code}',
      url,
    ],
    { encoding: 'utf8', env: safeProcessEnv() },
  )
  if (result.status !== 0) {
    throw new Error(
      `Repository visibility check failed. Where: ${url}. Saw: ${String(result.stderr ?? '').trim() || `curl exit ${result.status ?? 1}`}. Fix: check public repository access and retry.`,
    )
  }
  // curl appends its final response status after the headers in write-out output.
  const statusMatch = /(?:^|\n)(\d{3})\s*$/u.exec(String(result.stdout ?? ''))
  const status = statusMatch ? Number(statusMatch[1]) : 0
  return resolveRepositoryVisibilityFromHeadStatus(status, url)
}

export function resolveRepositoryVisibilityFromHeadStatus(
  status: number,
  url: string,
): RepositoryVisibility {
  if (status >= 200 && status < 300) {
    return 'public'
  }
  if (status === 404) {
    return 'private'
  }
  throw new Error(
    `Repository visibility check failed. Where: ${url}. Saw: HTTP ${status || 'unknown'}; wanted HTTP 2xx or 404. Fix: check the repository URL and retry.`,
  )
}

function parseIncludedResponse(
  responseText: string,
): GhApiResponse | undefined {
  // `gh --include` prints the HTTP status line, headers, a blank line, then the body.
  const match =
    /^(HTTP\/\S+\s+(\d+)[^\r\n]*)(?:\r?\n)([\s\S]*?)\r?\n\r?\n([\s\S]*)$/u.exec(
      responseText,
    )
  if (!match) {
    return undefined
  }
  const headers = Object.create(null) as Record<string, string>
  const headerLines = match[3]!.split(/\r?\n/u)
  for (let i = 0, { length } = headerLines; i < length; i += 1) {
    const line = headerLines[i]!
    const separator = line.indexOf(':')
    if (separator > 0) {
      headers[line.slice(0, separator).trim().toLowerCase()] = line
        .slice(separator + 1)
        .trim()
    }
  }
  return { body: match[4]!, headers, status: Number(match[2]) }
}

function runGhApi(
  args: readonly string[],
  options?: AdminPushGithubOptions | undefined,
): GhApiResponse {
  const opts = { __proto__: null, ...options } as typeof options
  const runner = opts?.runGh ?? defaultGhRunner
  const result = runner(args, opts?.input)
  return resolveGhApiResponse(result, opts)
}

async function runGhApiAsync(
  args: readonly string[],
  options?: AsyncAdminPushGithubOptions | undefined,
): Promise<GhApiResponse> {
  const opts = { __proto__: null, ...options } as typeof options
  const runner = opts?.runGh ?? defaultGhRunnerAsync
  const result = await runner(args, opts?.input)
  return resolveGhApiResponse(result, opts)
}

function resolveGhApiResponse(
  result: ReturnType<GhApiRunner>,
  options?: { allowEmptySuccess?: boolean | undefined } | undefined,
): GhApiResponse {
  const opts = { __proto__: null, ...options } as typeof options
  const response = parseGhApiResponse(result, {
    allowEmptySuccess: opts?.allowEmptySuccess,
  })
  if (!response) {
    throw new AdminPushGithubError(
      `GitHub API response was unreadable. Saw: ${result.stderr.trim() || `gh exit ${result.status ?? 1}`}. Fix: restore GitHub CLI authentication and retry.`,
      result.status ?? 1,
      {},
    )
  }
  if (hasFailedGhApiResponse(result, response)) {
    const retry = response.headers['retry-after']
    const remaining = response.headers['x-ratelimit-remaining']
    const reset = response.headers['x-ratelimit-reset']
    const guidance = retry
      ? ` GitHub requested a retry after ${retry} seconds; this command will not retry writes automatically.`
      : remaining === '0'
        ? ` GitHub rate limit resets at ${reset ?? 'an unspecified time'}; this command will not retry automatically.`
        : ''
    throw new AdminPushGithubError(
      `GitHub API request failed. Saw: HTTP ${response.status}${result.stderr.trim() ? ` — ${result.stderr.trim()}` : ''}.${guidance} Fix: resolve the GitHub response before retrying.`,
      response.status,
      response.headers,
    )
  }
  return response
}

function hasFailedGhApiResponse(
  result: ReturnType<GhApiRunner>,
  response: GhApiResponse,
): boolean {
  return (
    (result.status ?? 1) !== 0 ||
    response.status < 200 ||
    response.status >= 300
  )
}

function parseGhApiResponse(
  result: ReturnType<GhApiRunner>,
  options?: { allowEmptySuccess?: boolean | undefined } | undefined,
): GhApiResponse | undefined {
  const opts = { __proto__: null, ...options } as typeof options
  const response = parseIncludedResponse(result.stdout)
  if (
    response ||
    opts?.allowEmptySuccess !== true ||
    result.status !== 0 ||
    !isEmptySuccessfulResponse(result.stdout)
  ) {
    return response
  }
  return { body: '', headers: Object.create(null), status: 204 }
}

function isEmptySuccessfulResponse(output: string): boolean {
  if (output.length === 0) {
    return true
  }
  const lines = normalizePath(output).split(/\r?\n/u)
  if (!/^HTTP\/\S+\s+204\b/u.test(lines[0] ?? '')) {
    return false
  }
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!
    if (line.length > 0 && line.indexOf(':') <= 0) {
      return false
    }
  }
  return true
}

function parseRepository(
  body: string,
  host: string,
  owner: string,
  repo: string,
  readVisibility?: RepositoryVisibilityReader | undefined,
): AdminPushRepository {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Error(
      `Repository response is invalid JSON. Where: ${owner}/${repo}. Saw: unparsable response. Fix: check GitHub CLI output and retry.`,
    )
  }
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new Error(
      `Repository response has an invalid shape. Where: ${owner}/${repo}. Saw: non-object response. Fix: check repository access and retry.`,
    )
  }
  const record = payload as Record<string, unknown>
  if (
    typeof record['full_name'] !== 'string' ||
    record['full_name'].toLowerCase() !== `${owner}/${repo}`.toLowerCase()
  ) {
    throw new Error(
      'Repository identity changed. Where: GitHub repository response. Saw a different full_name; wanted the exact push destination. Fix: refresh the origin and retry.',
    )
  }
  const admin = readRepositoryAdmin(record['permissions'])
  const visibility = repositoryVisibility(
    record['visibility'],
    host,
    owner,
    repo,
    readVisibility,
  )
  const branch = record['default_branch']
  const rawProperties = record['custom_properties']
  if (
    visibility === undefined ||
    typeof branch !== 'string' ||
    branch.length === 0 ||
    typeof rawProperties !== 'object' ||
    rawProperties === null ||
    Array.isArray(rawProperties)
  ) {
    throw new Error(
      `Repository response lacks required settings. Where: ${owner}/${repo}. Saw: missing default branch or custom properties. Fix: check the repository response and organization custom-property configuration.`,
    )
  }
  const properties = parseRepositoryProperties(rawProperties)
  return {
    admin,
    branch,
    host,
    owner,
    properties,
    repositoryAdmin: admin,
    repo,
    visibility,
  }
}

function repositoryVisibility(
  value: unknown,
  host: string,
  owner: string,
  repo: string,
  readVisibility?: RepositoryVisibilityReader | undefined,
): RepositoryVisibility | undefined {
  if (isRepositoryVisibility(value)) {
    return value
  }
  return value === undefined ? readVisibility?.(host, owner, repo) : undefined
}

function isRepositoryVisibility(value: unknown): value is RepositoryVisibility {
  return value === 'internal' || value === 'private' || value === 'public'
}

function readRepositoryAdmin(permissions: unknown): boolean {
  return (
    typeof permissions === 'object' &&
    permissions !== null &&
    Reflect.get(permissions, 'admin') === true
  )
}

function parseRepositoryProperties(
  rawProperties: object,
): Record<string, string | null> {
  const properties = Object.create(null) as Record<string, string | null>
  for (const [name, value] of Object.entries(rawProperties)) {
    if (value === null || typeof value === 'string') {
      properties[name] = value
    }
  }
  return properties
}

export function readAdminPushRepository(
  config: { host: string; owner: string; repo: string },
  options?: AdminPushGithubOptions | undefined,
): AdminPushRepository {
  const path = `repos/${config.owner}/${config.repo}`
  const credential = options?.runGh
    ? undefined
    : captureRepositoryAdminCredential(config.host)
  const boundOptions = credential
    ? {
        __proto__: null,
        ...options,
        runGh: (args: readonly string[], input?: string | undefined) =>
          defaultGhRunner(args, input, credential.environment),
      }
    : options
  const response = runGhApi(
    ['api', '--include', '--hostname', config.host, path],
    boundOptions,
  )
  const repository = parseRepository(
    response.body,
    config.host,
    config.owner,
    config.repo,
    options?.readVisibility ?? readRepositoryVisibility,
  )
  if (credential) {
    if (!repository.admin) {
      const organizationAccess = readOrganizationAdminAccess({
        credential,
        host: config.host,
        organization: config.owner,
        refresh: true,
      })
      repository.admin = organizationAccess?.admin === true
      repository.organizationAdmin = organizationAccess?.organizationAdmin
      repository.enterpriseAdmin = organizationAccess?.enterpriseAdmin
    }
    rememberRepositoryAdminAccess(config, repository, credential)
  }
  return repository
}

export async function readAdminPushRepositoryAndRulesetList(
  config: { host: string; owner: string; repo: string },
  options?: AsyncAdminPushGithubOptions | undefined,
): Promise<PreparedAdminPushRepository> {
  const results = await Promise.allSettled([
    readAdminPushRepositoryAsync(config, options),
    readAdminPushRulesetList(config, runGhApiAsync, options),
  ])
  const { 0: repositoryResult, 1: rulesetResult } = results
  if (repositoryResult.status === 'rejected') {
    throw repositoryResult.reason
  }
  if (rulesetResult.status === 'rejected') {
    throw rulesetResult.reason
  }
  return {
    repository: {
      ...repositoryResult.value,
      enterpriseExemptions: readAdminPushEnterpriseExemptions(
        rulesetResult.value,
      ),
    },
    rulesetList: rulesetResult.value,
  }
}

async function readAdminPushRepositoryAsync(
  config: { host: string; owner: string; repo: string },
  options?: AsyncAdminPushGithubOptions | undefined,
): Promise<AdminPushRepository> {
  const credential = options?.runGh
    ? undefined
    : captureRepositoryAdminCredential(config.host)
  const boundOptions = credential
    ? {
        __proto__: null,
        ...options,
        runGh: (args: readonly string[], input?: string | undefined) =>
          defaultGhRunnerAsync(args, input, credential.environment),
      }
    : options
  const response = await runGhApiAsync(
    [
      'api',
      '--include',
      '--hostname',
      config.host,
      `repos/${config.owner}/${config.repo}`,
    ],
    boundOptions,
  )
  const repository = parseRepository(
    response.body,
    config.host,
    config.owner,
    config.repo,
    options?.readVisibility ?? readRepositoryVisibility,
  )
  if (credential) {
    if (!repository.admin) {
      const organizationAccess = readOrganizationAdminAccess({
        credential,
        host: config.host,
        organization: config.owner,
        refresh: true,
      })
      repository.admin = organizationAccess?.admin === true
      repository.organizationAdmin = organizationAccess?.organizationAdmin
      repository.enterpriseAdmin = organizationAccess?.enterpriseAdmin
    }
    rememberRepositoryAdminAccess(config, repository, credential)
  }
  return repository
}

export async function verifyAdminPushPullRequestRule(
  config: { host: string; owner: string; repo: string; branch: string },
  options?: VerifyAdminPushPullRequestRuleOptions | undefined,
): Promise<void> {
  const opts = {
    __proto__: null,
    ...options,
  } as VerifyAdminPushPullRequestRuleOptions
  return verifyAdminPushProtection(config, runGhApiAsync, {
    ...opts.protection,
    github: opts.github ?? opts.protection?.github,
    prefetchedList: opts.prefetchedList ?? opts.protection?.prefetchedList,
  })
}

export function patchAdminPushProperties(
  config: { host: string; owner: string; repo: string },
  properties: Readonly<Record<string, string | null>>,
  options?: AdminPushGithubOptions | undefined,
): GhApiResponse | undefined {
  const names = Object.keys(properties)
  if (names.length === 0) {
    return undefined
  }
  const entries = names.map(name => ({
    __proto__: null,
    property_name: name,
    value: properties[name],
  }))
  const body = JSON.stringify({ properties: entries })
  const path = `repos/${config.owner}/${config.repo}/properties/values`
  const opts = {
    __proto__: null,
    ...options,
    allowEmptySuccess: true,
    input: body,
  } as typeof options
  return runGhApi(
    [
      'api',
      '--include',
      '--hostname',
      config.host,
      '-X',
      'PATCH',
      path,
      '--input',
      '-',
    ],
    opts,
  )
}

export function parseGhApiIncludedResponse(
  output: string,
): GhApiResponse | undefined {
  return parseIncludedResponse(output)
}
