import { errorMessage, errorWithCause } from '../../../errors/message.mts'
import { httpResponse } from './http.mts'

import type { HttpOptions, HttpResult } from './http.mts'

const STATUS_URL = 'https://www.githubstatus.com/api/v2/components.json'
const RATE_LIMITS = new Map<
  string,
  {
    limit: number | undefined
    remaining: number | undefined
    resetEpochSeconds: number | undefined
    resource: string
    used: number | undefined
  }
>()

function header(response: HttpResult, name: string): string | undefined {
  return response.headers.get(name) ?? undefined
}

function recordRateLimit(response: HttpResult): void {
  const resource = header(response, 'x-ratelimit-resource') || 'core'
  const limit = Number.parseInt(header(response, 'x-ratelimit-limit') ?? '', 10)
  const remaining = Number.parseInt(
    header(response, 'x-ratelimit-remaining') ?? '',
    10,
  )
  const resetEpochSeconds = Number.parseInt(
    header(response, 'x-ratelimit-reset') ?? '',
    10,
  )
  const used = Number.parseInt(header(response, 'x-ratelimit-used') ?? '', 10)
  const snapshot = {
    limit: Number.isFinite(limit) ? limit : undefined,
    remaining: Number.isFinite(remaining) ? remaining : undefined,
    resetEpochSeconds: Number.isFinite(resetEpochSeconds)
      ? resetEpochSeconds
      : undefined,
    resource,
    used: Number.isFinite(used) ? used : undefined,
  }
  if (
    snapshot.limit !== undefined ||
    snapshot.remaining !== undefined ||
    snapshot.resetEpochSeconds !== undefined ||
    snapshot.used !== undefined
  ) {
    RATE_LIMITS.set(resource, snapshot)
  }
}

export function getRecordedRateLimit(resource = 'core'):
  | {
      limit: number | undefined
      remaining: number | undefined
      resetEpochSeconds: number | undefined
      resource: string
      used: number | undefined
    }
  | undefined {
  return RATE_LIMITS.get(resource)
}

async function statusNote(): Promise<string> {
  try {
    const response = await httpResponse(STATUS_URL, { timeout: 4000 })
    if (!response.ok) {
      return ' (githubstatus.com unreachable — could not confirm platform health)'
    }
    const body = JSON.parse(new TextDecoder().decode(response.body)) as {
      components?: Array<{ id: string; name: string; status: string }>
    }
    const names = new Map([
      ['br0l2tvcx85d', 'Actions'],
      ['8l4ygp009s5s', 'Git Operations'],
      ['brv1bkgrwx7q', 'API Requests'],
    ])
    const components = (body.components ?? [])
      .filter(component => names.has(component.id))
      .map(component => ({
        name: names.get(component.id)!,
        status: component.status,
      }))
    const degraded = components.filter(item => item.status !== 'operational')
    if (degraded.length === 0) {
      return '\nGitHub platform status: all monitored components operational — this may be a transient issue or a request-specific error.'
    }
    return `\nGitHub platform status at time of failure:\n${degraded.map(item => `  ${item.name}: ${item.status}`).join('\n')}`
  } catch {
    return ' (githubstatus.com unreachable — could not confirm platform health)'
  }
}

function rateLimitError(response: HttpResult, body: string): Error | undefined {
  const lower = body.toLowerCase()
  const remaining = header(response, 'x-ratelimit-remaining')
  const isRateLimit =
    response.status === 429 ||
    (response.status === 403 &&
      (remaining === '0' ||
        lower.includes('rate limit') ||
        lower.includes('abuse detection')))
  if (!isRateLimit) {
    return undefined
  }
  const wait = rateLimitWaitSeconds(response)
  const limit = getRecordedRateLimit()?.limit
  const anonymous =
    limit !== undefined && limit <= 60
      ? ' This request went out UNAUTHENTICATED (60/hour); set GITHUB_TOKEN or run `gh auth login` for 5000/hour.'
      : ''
  return new Error(
    `GitHub API rate limit exceeded${wait === undefined ? '' : `. Resets at ${new Date(Date.now() + wait * 1000).toLocaleString()}`}.${anonymous}`,
  )
}

function rateLimitWaitSeconds(response: HttpResult): number | undefined {
  const retryAfter = header(response, 'retry-after')
  const retryAfterDate = retryAfter ? Date.parse(retryAfter) : Number.NaN
  const retryAfterSeconds =
    retryAfter && /^\d+$/.test(retryAfter)
      ? Number.parseInt(retryAfter, 10)
      : Number.isFinite(retryAfterDate)
        ? Math.max(0, Math.floor((retryAfterDate - Date.now()) / 1000))
        : undefined
  const reset = Number.parseInt(header(response, 'x-ratelimit-reset') ?? '', 10)
  const wait =
    retryAfterSeconds ??
    (Number.isFinite(reset)
      ? Math.max(0, reset - Math.floor(Date.now() / 1000))
      : undefined)
  return wait
}

export async function fetchGitHub<T>(
  url: string,
  options: HttpOptions & { token?: string | undefined },
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'vowen-packages-github-client',
    ...options.headers,
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`
  }

  let response: HttpResult
  try {
    response = await httpResponse(url, { ...options, headers })
  } catch (error) {
    throw errorWithCause(
      `GitHub API request failed: ${errorMessage(error)}.${await statusNote()}`,
      error,
    )
  }
  recordRateLimit(response)
  const body = new TextDecoder().decode(response.body)
  if (!response.ok) {
    const limited = rateLimitError(response, body)
    if (limited) {
      throw limited
    }
    if (response.status >= 500) {
      throw new Error(
        `GitHub API error ${response.status}: ${response.statusText}.${await statusNote()}`,
      )
    }
    throw new Error(
      `GitHub API error ${response.status}: ${response.statusText}`,
    )
  }
  if (response.body.byteLength === 0) {
    throw new Error(`GitHub API returned HTTP 200 with empty body: ${url}`)
  }
  try {
    return JSON.parse(body) as T
  } catch (error) {
    throw errorWithCause(
      `Failed to parse GitHub API response: ${errorMessage(error)}\nURL: ${url}\nResponse may be malformed or incomplete.`,
      error,
    )
  }
}
