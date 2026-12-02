/**
 * @file Git subprocess and GitHub REST helpers for the Node.js security
 *   release bot.
 */

import { spawnSync } from 'node:child_process'

import {
  FALLBACK_MARKER,
  PR_MARKER,
  renderFallbackIssue,
  renderReminderIssue,
  renderSecurityPr,
} from './render.mts'

import type { NodeSecurityReport, UpcomingReminder } from './state.mts'

const REMINDER_LABEL = 'node-security-release'

export interface GitHubIssue {
  readonly number: number
  readonly title: string
  readonly body: string | null
  readonly html_url: string
}

export interface GitHubPr {
  readonly number: number
  readonly title: string
  readonly body: string | null
  readonly html_url: string
  readonly mergeable?: boolean | null | undefined
  readonly mergeable_state?: string | undefined
}

export type GitRunner = (
  args: readonly string[],
  cwd: string,
) => {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export type GitHubRequest = <T>(
  method: string,
  apiPath: string,
  body?: unknown,
) => Promise<{ readonly status: number; readonly data: T }>

export function defaultGit(
  args: readonly string[],
  cwd: string,
): {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
} {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

export function gitWithAuthArgs(
  token: string,
  args: readonly string[],
): string[] {
  if (!token) {
    return [...args]
  }
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  return [
    '-c',
    `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
    ...args,
  ]
}

export function createDefaultGitHub(token: string): GitHubRequest {
  return async <T,>(method: string, apiPath: string, body?: unknown) => {
    const response = await fetch(`https://api.github.com${apiPath}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'vowen-node-security-bot/1.0',
        'x-github-api-version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const text = await response.text()
    const data = (text ? JSON.parse(text) : undefined) as T
    return { status: response.status, data }
  }
}

export async function resolveDefaultBaseBranch(
  github: GitHubRequest,
  repo: string,
  explicitBase: string | undefined,
): Promise<string> {
  if (explicitBase) {
    return explicitBase
  }
  const res = await github<{ readonly default_branch?: string }>(
    'GET',
    `/repos/${repo}`,
  ).catch(() => ({ status: 500, data: undefined }))
  return res.status >= 200 && res.status < 300 && res.data?.default_branch
    ? res.data.default_branch
    : 'main'
}

export async function findOpenIssueByMarker(
  github: GitHubRequest,
  repo: string,
  marker: string,
): Promise<GitHubIssue | undefined> {
  const res = await github<GitHubIssue[]>(
    'GET',
    `/repos/${repo}/issues?state=open&per_page=100`,
  )
  if (res.status < 200 || res.status >= 300 || !Array.isArray(res.data)) {
    return undefined
  }
  return res.data.find(issue => issue.body?.includes(marker))
}

export async function upsertReminderIssue(
  github: GitHubRequest,
  repo: string,
  reminder: UpcomingReminder,
  report: NodeSecurityReport,
): Promise<GitHubIssue> {
  await github('POST', `/repos/${repo}/labels`, {
    name: REMINDER_LABEL,
    color: 'd93f0b',
    description: 'Scheduled or active Node.js security release tracking',
  }).catch(() => undefined)
  const rendered = renderReminderIssue(reminder, report)
  const existing = await findOpenIssueByMarker(github, repo, rendered.marker)
  if (existing) {
    const updated = await github<GitHubIssue>(
      'PATCH',
      `/repos/${repo}/issues/${existing.number}`,
      { title: rendered.title, body: rendered.body },
    )
    return updated.data
  }
  const created = await github<GitHubIssue>('POST', `/repos/${repo}/issues`, {
    title: rendered.title,
    body: rendered.body,
    labels: [REMINDER_LABEL],
  })
  return created.data
}

export async function postIssueCommentIfMissing(
  github: GitHubRequest,
  repo: string,
  issueNumber: number,
  marker: string,
  body: string,
): Promise<boolean> {
  const commentsRes = await github<Array<{ readonly body?: string | null }>>(
    'GET',
    `/repos/${repo}/issues/${issueNumber}/comments?per_page=100`,
  )
  if (
    Array.isArray(commentsRes.data) &&
    commentsRes.data.some(c => c.body?.includes(marker))
  ) {
    return false
  }
  await github('POST', `/repos/${repo}/issues/${issueNumber}/comments`, {
    body: `${marker}\n${body}`,
  })
  return true
}

export function isWorkflowPermissionError(stderr: string): boolean {
  return /refusing to allow .* workflow without .*workflows.* permission/iu.test(
    stderr,
  )
}

export async function syncFallbackIssue(
  github: GitHubRequest,
  repo: string,
  changedFiles: readonly string[],
): Promise<GitHubIssue> {
  const fallback = renderFallbackIssue(changedFiles)
  const existing = await findOpenIssueByMarker(github, repo, FALLBACK_MARKER)
  if (existing) {
    const updated = await github<GitHubIssue>(
      'PATCH',
      `/repos/${repo}/issues/${existing.number}`,
      { body: fallback.body },
    )
    return updated.data
  }
  const created = await github<GitHubIssue>('POST', `/repos/${repo}/issues`, {
    title: fallback.title,
    body: fallback.body,
  })
  return created.data
}

export async function syncPullRequest(
  github: GitHubRequest,
  repo: string,
  branch: string,
  baseBranch: string,
  report: NodeSecurityReport,
  changedFiles: readonly string[],
  reminderIssueNumber: number | undefined,
): Promise<GitHubPr> {
  const prContent = renderSecurityPr(report, changedFiles, reminderIssueNumber)
  const owner = repo.split('/')[0] ?? ''
  const prsRes = await github<GitHubPr[]>(
    'GET',
    `/repos/${repo}/pulls?state=open&head=${owner}:${branch}`,
  )
  const existingPr = Array.isArray(prsRes.data)
    ? (prsRes.data.find(p => p.body?.includes(PR_MARKER)) ?? prsRes.data[0])
    : undefined

  const pr = existingPr
    ? (
        await github<GitHubPr>(
          'PATCH',
          `/repos/${repo}/pulls/${existingPr.number}`,
          { title: prContent.title, body: prContent.body },
        )
      ).data
    : (
        await github<GitHubPr>('POST', `/repos/${repo}/pulls`, {
          title: prContent.title,
          body: prContent.body,
          head: branch,
          base: baseBranch,
          draft: false,
          maintainer_can_modify: true,
        })
      ).data

  const prStatus = await github<GitHubPr>(
    'GET',
    `/repos/${repo}/pulls/${pr.number}`,
  ).catch(() => ({ status: 500, data: undefined }))

  return {
    ...pr,
    mergeable: prStatus.data?.mergeable ?? pr.mergeable ?? null,
    mergeable_state:
      prStatus.data?.mergeable_state ?? pr.mergeable_state ?? undefined,
  }
}
