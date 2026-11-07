import type { ScriptResult } from '../process/script-result.mts'
import process from 'node:process'
import { getScriptLogger } from '../process/script-output.mts'
import { isCI } from '@fleet/lib-stable/env/ci'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { isObject } from '@fleet/lib-stable/objects/predicates'
import { resolveRepo } from '../lint-github-settings/detect.mts'
import { OWNS_RELOCATED_TESTS } from '../paths.mts'
import { selectRepos } from './repo-filter.mts'
import type { NamedRepo, RepoSelection } from './repo-filter.mts'

const logger = getScriptLogger()

let checkedRepositories = 0
let skippedRepositories = 0
let unavailableRequests = 0

function probeSettingsUser(): unknown {
  const result = spawnSync('gh', ['api', 'user'], { encoding: 'utf8' })
  if (result.status !== 0) {
    return undefined
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    return undefined
  }
}

export function assertLocalSettingsUser(
  options: {
    ci?: boolean | undefined
    probeUser?: (() => unknown) | undefined
    quiet?: boolean | undefined
  } = {},
): { login: string; role: string } {
  checkedRepositories = 0
  skippedRepositories = 0
  unavailableRequests = 0
  if (options.ci ?? isCI()) {
    throw new Error(
      'GitHub settings audit refused in CI. Expected a local developer session. Run this command locally with your signed-in gh account.',
    )
  }
  const user = (options.probeUser ?? probeSettingsUser)()
  if (
    !isObject(user) ||
    user['type'] !== 'User' ||
    typeof user['login'] !== 'string' ||
    !user['login'] ||
    user['login'].endsWith('[bot]')
  ) {
    throw new Error(
      'GitHub settings account verification failed. Expected an authenticated human User, not an App or bot. Run gh auth login with your developer account and retry.',
    )
  }
  const quiet = options.quiet ?? process.argv.includes('--quiet')
  const role = quiet ? 'unavailable' : currentSettingsRole()
  if (!quiet) {
    logger.log(`Executing sweep as ${user['login']} using ${role} permissions.`)
  }
  return { login: user['login'], role }
}

function currentSettingsRole(): string {
  const origin = resolveRepo()
  if (!origin) {
    return 'unavailable'
  }
  const response = readSettingsAccess(`repos/${origin}`)
  if (classifySettingsAccess(response) === 'error') {
    throw new Error(
      'GitHub repository role lookup failed. Expected readable repository metadata. Check API availability and retry.',
    )
  }
  const permissions = isObject(response.body)
    ? response.body['permissions']
    : undefined
  if (!isObject(permissions)) {
    if (classifySettingsAccess(response) === 'available') {
      requireSettingsValue(undefined)
    }
    return 'unavailable'
  }
  if (permissions['admin'] === true) {
    return 'admin'
  }
  if (permissions['push'] === true) {
    return 'write'
  }
  return permissions['pull'] === true ? 'read' : 'unavailable'
}

export function selectLocalSettingsRepos<T extends NamedRepo>(
  repos: readonly T[],
  selectors: readonly string[],
  options: {
    keel?: boolean | undefined
    origin?: string | undefined
  } = {},
): RepoSelection<T> {
  if (options.vowen ?? OWNS_RELOCATED_TESTS) {
    return selectRepos(repos, selectors)
  }
  const origin = 'origin' in options ? options.origin : resolveRepo()
  const current = origin ? selectRepos(repos, [origin]).selected : []
  if (current.length !== 1) {
    throw new Error(
      'GitHub settings repository selection failed. The origin remote does not identify one registered keel member. Set the correct origin and register the repository before retrying.',
    )
  }
  const selection = selectRepos(current, selectors)
  if (selection.unmatched.length) {
    throw new Error(
      'GitHub settings repository selection refused. A member checkout can audit only its registered origin. Run a keel-wide selection from keel instead.',
    )
  }
  return selection
}

export function classifySettingsAccess(response: {
  status: number | undefined
  message?: string | undefined
  rateRemaining?: number | undefined
}): 'available' | 'unavailable' | 'error' {
  if (
    response.status !== undefined &&
    response.status >= 200 &&
    response.status < 300
  ) {
    return 'available'
  }
  if (response.status === 404) {
    return 'unavailable'
  }
  const message = response.message?.toLowerCase() ?? ''
  if (
    response.status === 403 &&
    response.rateRemaining !== 0 &&
    !message.includes('rate limit') &&
    !message.includes('abuse') &&
    [
      'resource not accessible by integration',
      'resource not accessible by personal access token',
      'must have admin rights',
      'must have administrative rights',
    ].some(part => message.includes(part))
  ) {
    return 'unavailable'
  }
  return 'error'
}

export interface SettingsAccessResponse {
  status: number | undefined
  message?: string | undefined
  rateRemaining?: number | undefined
  body?: unknown | undefined
}

export function readSettingsAccess(endpoint: string): SettingsAccessResponse {
  const result = spawnSync('gh', ['api', '--include', endpoint], {
    encoding: 'utf8',
  })
  return parseSettingsAccessResponse(result.stdout, { status: result.status })
}

export function parseSettingsAccessResponse(
  raw: string,
  config: { status: number | null },
): SettingsAccessResponse {
  const opts = { __proto__: null, ...config } as typeof config
  const boundary = /\r?\n\r?\n/u.exec(raw)
  const headers = boundary ? raw.slice(0, boundary.index) : ''
  const statusMatch = /^HTTP\/[\d.]+\s+(\d+)/u.exec(headers)
  const status = statusMatch ? Number(statusMatch[1]) : undefined
  let body: unknown
  try {
    body = JSON.parse(
      boundary ? raw.slice(boundary.index + boundary[0].length) : raw,
    )
  } catch {
    body = undefined
  }
  if (
    status !== undefined &&
    status >= 200 &&
    status < 300 &&
    (opts.status !== 0 || !isObject(body) || Array.isArray(body))
  ) {
    throw new Error(
      'GitHub repository metadata is invalid. Expected a successful JSON object response. Check API availability and retry.',
    )
  }
  const remaining = /^x-ratelimit-remaining:\s*(\d+)/imu.exec(headers)
  return {
    status,
    body,
    message:
      isObject(body) && typeof body['message'] === 'string'
        ? body['message']
        : undefined,
    rateRemaining: remaining ? Number(remaining[1]) : undefined,
  }
}

export function filterSettingsRepos<T extends NamedRepo>(
  repos: readonly T[],
  options: {
    probe?: ((repo: T) => SettingsAccessResponse) | undefined
    requireAdmin?: boolean | undefined
  } = {},
): { selected: T[]; skipped: T[] } {
  const selected: T[] = []
  const skipped: T[] = []
  for (const repo of repos) {
    const response = options.probe
      ? options.probe(repo)
      : readSettingsAccess(`repos/${repo.owner}/${repo.name}`)
    const access = classifySettingsAccess(response)
    if (access === 'error') {
      throw new Error(
        `GitHub settings request failed for ${repo.owner}/${repo.name}. Saw HTTP ${response.status ?? 'unknown'}; expected repository permissions. Check connectivity and API availability before retrying.`,
      )
    }
    const permissions = isObject(response.body)
      ? response.body['permissions']
      : undefined
    if (access === 'available' && !isObject(permissions)) {
      requireSettingsValue(undefined)
    }
    if (
      access === 'available' &&
      isObject(permissions) &&
      (permissions['admin'] === true ||
        (!options.requireAdmin && permissions['pull'] === true))
    ) {
      selected.push(repo)
    } else {
      skipped.push(repo)
    }
  }
  checkedRepositories += selected.length
  skippedRepositories += skipped.length
  return { selected, skipped }
}

export function assertSettingsCommandResult(result: {
  status: number | null
  stderr?: string | { toString(): string } | undefined
}): 'available' | 'unavailable' {
  if (result.status === 0) {
    return 'available'
  }
  const message = result.stderr?.toString() ?? ''
  const match = /\(HTTP (\d{3})\)/u.exec(message)
  const status = match ? Number(match[1]) : undefined
  if (classifySettingsAccess({ status, message }) === 'unavailable') {
    recordUnavailableSettingsRequest()
    return 'unavailable'
  }
  throw new Error(
    `GitHub settings command failed. Saw HTTP ${status ?? 'unknown'}; expected a successful response or an explicit permission refusal. Check network access and API availability, then retry.`,
  )
}

export function settingsAuditResult(): ScriptResult {
  const exitCode = typeof process.exitCode === 'number' ? process.exitCode : 0
  return {
    exitCode,
    data: {
      checked: unavailableRequests ? 0 : checkedRepositories,
      skipped:
        skippedRepositories + (unavailableRequests ? checkedRepositories : 0),
      unknown:
        !checkedRepositories && !skippedRepositories && !unavailableRequests
          ? 1
          : 0,
      status: exitCode
        ? 'drift'
        : unavailableRequests
          ? 'skipped'
          : checkedRepositories
            ? skippedRepositories
              ? 'partial'
              : 'pass'
            : skippedRepositories
              ? 'skipped'
              : 'unknown',
    },
  }
}

export function requireSettingsValue<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error(
      'GitHub settings response is invalid. Expected the endpoint schema, but the response could not be parsed. Check API availability and retry.',
    )
  }
  return value
}

export function recordUnavailableSettingsRequest(): void {
  unavailableRequests += 1
}
