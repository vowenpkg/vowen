import type { IncomingHttpHeaders } from 'node:http'

export interface ReleaseChecksumGithubRateLimit {
  limit: number | undefined
  remaining: number | undefined
  resetEpochSeconds: number | undefined
  resource: string
  used: number | undefined
}

const rateLimits = new Map<string, ReleaseChecksumGithubRateLimit>()

function headerValue(
  headers: IncomingHttpHeaders,
  name: string,
): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function parseHeaderInt(
  headers: IncomingHttpHeaders,
  name: string,
): number | undefined {
  const value = headerValue(headers, name)
  if (!value) {
    return undefined
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function readReleaseChecksumGithubRateLimit(
  headers: IncomingHttpHeaders,
): ReleaseChecksumGithubRateLimit | undefined {
  const limit = parseHeaderInt(headers, 'x-ratelimit-limit')
  const remaining = parseHeaderInt(headers, 'x-ratelimit-remaining')
  const resetEpochSeconds = parseHeaderInt(headers, 'x-ratelimit-reset')
  const used = parseHeaderInt(headers, 'x-ratelimit-used')
  if (
    limit === undefined &&
    remaining === undefined &&
    resetEpochSeconds === undefined &&
    used === undefined
  ) {
    return undefined
  }
  return {
    limit,
    remaining,
    resetEpochSeconds,
    resource: headerValue(headers, 'x-ratelimit-resource') || 'core',
    used,
  }
}

export function recordReleaseChecksumGithubRateLimit(
  headers: IncomingHttpHeaders,
): ReleaseChecksumGithubRateLimit | undefined {
  const snapshot = readReleaseChecksumGithubRateLimit(headers)
  if (snapshot) {
    rateLimits.set(snapshot.resource, snapshot)
  }
  return snapshot
}

export function getReleaseChecksumGithubRateLimit(
  resource = 'core',
): ReleaseChecksumGithubRateLimit | undefined {
  return rateLimits.get(resource)
}

export function clearReleaseChecksumGithubRateLimits(): void {
  rateLimits.clear()
}
