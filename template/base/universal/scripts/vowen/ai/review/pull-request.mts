import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export type ReviewPullRequest = {
  readonly number: number
  readonly repository: string
  readonly url: string
  readonly title: string
  readonly description: string
  readonly baseSha: string
  readonly headSha: string
  readonly baseRef: string
  readonly headRef: string
  readonly checks: ReadonlyArray<{
    readonly name: string
    readonly state: string
  }>
}

export async function readReviewPullRequest(
  number: number,
): Promise<ReviewPullRequest> {
  const repositoryResult = await spawn(
    'gh',
    ['repo', 'view', '--json', 'nameWithOwner,id'],
    { stdio: 'pipe', stdioString: true },
  )
  const repositoryInfo = parseJsonObject(String(repositoryResult.stdout ?? ''))
  const repository = requiredString(repositoryInfo, 'nameWithOwner')
  const result = await spawn(
    'gh',
    [
      'pr',
      'view',
      String(number),
      '--repo',
      repository,
      '--json',
      'number,title,body,url,baseRefOid,headRefOid,baseRefName,headRefName,statusCheckRollup',
    ],
    { stdio: 'pipe', stdioString: true },
  )
  return parseReviewPullRequest(String(result.stdout ?? ''), repository)
}

export function parseReviewPullRequest(
  value: string,
  repository: string,
): ReviewPullRequest {
  const parsed = parseJsonObject(value)
  const number = parsed['number']
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
    throw new Error(
      'PR scope failed. Where: GitHub response. Saw: invalid PR number. Wanted: one PR record. Fix: verify the requested PR.',
    )
  }
  const checksValue = parsed['statusCheckRollup']
  const checks = Array.isArray(checksValue)
    ? checksValue.flatMap(check => {
        if (!isPlainObject(check)) {
          return []
        }
        const name =
          typeof check['name'] === 'string'
            ? check['name']
            : typeof check['context'] === 'string'
              ? check['context']
              : undefined
        if (name === undefined) {
          return []
        }
        const state =
          typeof check['conclusion'] === 'string'
            ? check['conclusion']
            : typeof check['state'] === 'string'
              ? check['state']
              : 'unknown'
        return [{ name, state }]
      })
    : []
  return {
    number,
    repository,
    url: requiredString(parsed, 'url'),
    title: requiredString(parsed, 'title'),
    description: typeof parsed['body'] === 'string' ? parsed['body'] : '',
    baseSha: requiredString(parsed, 'baseRefOid'),
    headSha: requiredString(parsed, 'headRefOid'),
    baseRef: requiredString(parsed, 'baseRefName'),
    headRef: requiredString(parsed, 'headRefName'),
    checks,
  }
}

function parseJsonObject(value: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(
      'PR scope failed. Where: GitHub response. Saw: invalid JSON. Wanted: one PR record. Fix: retry the read-only PR lookup.',
    )
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      'PR scope failed. Where: GitHub response. Saw: non-object result. Wanted: one PR record. Fix: retry the read-only PR lookup.',
    )
  }
  return parsed
}

function requiredString(value: Record<string, unknown>, key: string): string {
  const field = value[key]
  if (typeof field !== 'string' || field.length === 0) {
    throw new Error(
      `PR scope failed. Where: GitHub response field ${key}. Saw: missing value. Wanted: non-empty string. Fix: verify the requested PR.`,
    )
  }
  return field
}
