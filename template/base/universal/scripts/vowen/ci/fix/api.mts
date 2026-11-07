import { fetchGitHub } from '@fleet/lib-stable/github/request'
import {
  getGitHubRateLimitSnapshot,
  hasGitHubRateLimitBudget,
  resetInSeconds,
} from '@fleet/lib-stable/github/rate-limit'
import type { GitHubRateLimitError } from '@fleet/lib-stable/github/types'
import type { CiRun } from './wait.mts'

export interface CiApiQuery {
  readonly repo: string
  readonly token: string | undefined
  readonly deadlineMs: number
}

export interface CiRunListQuery extends CiApiQuery {
  readonly branch: string
  readonly sha: string
  readonly workflow?: string | undefined
}

export interface CiRunQuery extends CiApiQuery {
  readonly runId: number
}

export interface CiMonitorApiDeps {
  readonly fetch: typeof fetchGitHub
  readonly snapshot: typeof getGitHubRateLimitSnapshot
  readonly hasBudget: typeof hasGitHubRateLimitBudget
  readonly now: () => number
  readonly sleep: (milliseconds: number) => Promise<void>
}

const defaultDeps: CiMonitorApiDeps = {
  fetch: fetchGitHub,
  hasBudget: hasGitHubRateLimitBudget,
  now: () => Date.now(),
  sleep: milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
  snapshot: getGitHubRateLimitSnapshot,
}

function ciMonitorFailure(detail: string): Error {
  return new Error(
    `CI monitoring stopped. Where: GitHub Actions API. Saw: ${detail}; wanted a complete response within the monitor deadline. Fix: resume after the reported reset or repair Actions access.`,
  )
}

async function waitForCiApiReset(
  resetMs: number | undefined,
  query: CiApiQuery,
  deps: CiMonitorApiDeps,
): Promise<void> {
  if (
    resetMs === undefined ||
    !Number.isFinite(resetMs) ||
    resetMs <= deps.now()
  ) {
    throw ciMonitorFailure('rate limit without a future reset time')
  }
  if (resetMs >= query.deadlineMs) {
    throw ciMonitorFailure(
      `rate limit resets at ${new Date(resetMs).toISOString()}, after the monitor deadline`,
    )
  }
  while (deps.now() < resetMs) {
    await deps.sleep(Math.min(resetMs - deps.now(), 60_000))
  }
}

async function waitForCiApiBudget(
  query: CiApiQuery,
  deps: CiMonitorApiDeps,
): Promise<void> {
  if (!deps.hasBudget(1)) {
    const seconds = resetInSeconds(deps.snapshot(), deps.now())
    if (seconds === undefined || seconds > 0) {
      await waitForCiApiReset(
        seconds === undefined ? undefined : deps.now() + seconds * 1000,
        query,
        deps,
      )
    }
  }
}

export async function fetchCiMonitorResponse<T>(
  url: string,
  query: CiApiQuery,
  deps: CiMonitorApiDeps = defaultDeps,
): Promise<T> {
  await waitForCiApiBudget(query, deps)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remaining = query.deadlineMs - deps.now()
    if (remaining <= 0) {
      throw ciMonitorFailure('monitor deadline elapsed')
    }
    try {
      const response = await deps.fetch<T>(url, {
        token: query.token,
        timeout: Math.min(30_000, remaining),
      })
      if (deps.now() >= query.deadlineMs) {
        throw ciMonitorFailure('response arrived after the monitor deadline')
      }
      return response
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('status' in error) ||
        (error.status !== 403 && error.status !== 429)
      ) {
        throw error
      }
      const limited = error as GitHubRateLimitError
      const resetMs =
        limited.resetTime instanceof Date
          ? limited.resetTime.getTime()
          : undefined
      if (attempt === 2) {
        throw error
      }
      await waitForCiApiReset(resetMs, query, deps)
    }
  }
  throw ciMonitorFailure('rate-limit retry budget exhausted')
}

interface CiRunResponse {
  readonly conclusion?: string | null | undefined
  readonly event?: string | undefined
  readonly head_sha?: string | undefined
  readonly id?: number | undefined
  readonly status?: string | undefined
  readonly path?: string | undefined
  readonly head_branch?: string | undefined
  readonly repository?: { readonly full_name?: string | undefined } | undefined
}

function normalizeCiRun(entry: CiRunResponse): CiRun {
  if (!entry || typeof entry !== 'object') {
    throw ciMonitorFailure('malformed run')
  }
  return {
    conclusion: entry.conclusion,
    databaseId: entry.id,
    event: entry.event,
    headSha: entry.head_sha,
    status: entry.status,
    workflowPath: entry.path?.split('@')[0],
    branch: entry.head_branch,
    repository: entry.repository?.full_name,
  }
}

export async function listCiRunsViaApi(
  query: CiRunListQuery,
): Promise<CiRun[]> {
  const workflow = query.workflow ?? 'ci-gates.yml'
  const url = `https://api.github.com/repos/${query.repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?head_sha=${encodeURIComponent(query.sha)}&branch=${encodeURIComponent(query.branch)}&per_page=100`
  const response = await fetchCiMonitorResponse<{
    workflow_runs?: CiRunResponse[] | undefined
  }>(url, query)
  if (!Array.isArray(response.workflow_runs)) {
    throw ciMonitorFailure('missing workflow run list')
  }
  return response.workflow_runs.map(normalizeCiRun)
}

export async function readCiRunViaApi(query: CiRunQuery): Promise<CiRun> {
  return normalizeCiRun(
    await fetchCiMonitorResponse<CiRunResponse>(
      `https://api.github.com/repos/${query.repo}/actions/runs/${query.runId}`,
      query,
    ),
  )
}

export async function listCiJobsViaApi(query: CiRunQuery): Promise<unknown[]> {
  const jobs: unknown[] = []
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetchCiMonitorResponse<{
      jobs?: unknown[] | undefined
      total_count?: number | undefined
    }>(
      `https://api.github.com/repos/${query.repo}/actions/runs/${query.runId}/jobs?filter=latest&per_page=100&page=${page}`,
      query,
    )
    if (
      !Array.isArray(response.jobs) ||
      !Number.isSafeInteger(response.total_count) ||
      response.total_count! < 0
    ) {
      throw ciMonitorFailure('malformed job list')
    }
    jobs.push(...response.jobs)
    if (jobs.length === response.total_count) {
      return jobs
    }
    if (response.jobs.length === 0 || jobs.length > response.total_count!) {
      throw ciMonitorFailure('incomplete or changing job list')
    }
  }
  throw ciMonitorFailure('job pagination exceeded its bound')
}
