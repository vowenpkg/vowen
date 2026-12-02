/**
 * @file GitHub release/tag/issue audit runner for structured `@law-upstream`
 *   workaround entries (`law-upstream-registry.mts`).
 */

export type LawUpstreamKind = 'issue' | 'pr' | 'advisory'

export interface LawUpstreamMetadata {
  readonly lawId: string
  readonly file: string
  readonly repo: string
  readonly issue: number | string
  readonly kind: LawUpstreamKind
  readonly checkedTag: string
  readonly sourceUrl: string
  readonly summary: string
  readonly expiresWhen: string
}

export type UpstreamAuditStatus =
  | 'active'
  | 'needs-recheck'
  | 'potentially-expired'
  | 'fetch-error'

export interface UpstreamAuditResult {
  readonly lawId: string
  readonly file: string
  readonly repo: string
  readonly issue: number | string
  readonly checkedTag: string
  readonly latestTag?: string
  readonly issueState?: string
  readonly status: UpstreamAuditStatus
  readonly recommendation: string
  readonly sourceUrl: string
}

export interface UpstreamAuditSummary {
  ok: boolean
  auditedCount: number
  expiredCount: number
  recheckCount: number
  errorCount: number
  results: UpstreamAuditResult[]
}

export type UpstreamJsonFetcher = (
  url: string,
) => Promise<{ ok: boolean; status: number; data?: unknown; error?: string }>

const SEMVER_CORE_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/u
const DIGITS_ONLY_RE = /^\d+$/u

function comparePrerelease(latestPre: string, checkedPre: string): number {
  const latestParts = latestPre.split('.')
  const checkedParts = checkedPre.split('.')
  const minLen = Math.min(latestParts.length, checkedParts.length)
  for (let i = 0; i < minLen; i += 1) {
    const a = latestParts[i]!
    const b = checkedParts[i]!
    if (a === b) {
      continue
    }
    const aNum = DIGITS_ONLY_RE.test(a)
    const bNum = DIGITS_ONLY_RE.test(b)
    if (aNum && bNum) {
      return Number(a) - Number(b)
    }
    if (aNum !== bNum) {
      return aNum ? -1 : 1
    }
    return a < b ? -1 : 1
  }
  return latestParts.length - checkedParts.length
}

export function isTagNewer(latestTag: string, checkedTag: string): boolean {
  if (latestTag === checkedTag) {
    return false
  }
  const latest = SEMVER_CORE_RE.exec(latestTag)
  const checked = SEMVER_CORE_RE.exec(checkedTag)
  if (!latest || !checked) {
    return latestTag !== checkedTag
  }
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(latest[i]!) - Number(checked[i]!)
    if (diff !== 0) {
      return diff > 0
    }
  }
  const latestPre = latest[4]
  const checkedPre = checked[4]
  if (!latestPre && !checkedPre) {
    return false
  }
  if (!latestPre) {
    return true
  }
  if (!checkedPre) {
    return false
  }
  return comparePrerelease(latestPre, checkedPre) > 0
}

async function defaultFetchJson(
  url: string,
): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'vowen-code-is-law-upstream-audit',
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` }
    }
    return { ok: true, status: res.status, data: await res.json() }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

interface CachedTagResult {
  readonly ok: boolean
  readonly tag?: string
  readonly error?: string
}

function readJsonField(data: unknown, key: string): string | undefined {
  if (!data || typeof data !== 'object') {
    return undefined
  }
  const val = (data as Record<string, unknown>)[key]
  return typeof val === 'string' ? val : undefined
}

async function fetchLatestTagCached(
  repo: string,
  cache: Map<string, CachedTagResult>,
  fetchJson: UpstreamJsonFetcher,
): Promise<CachedTagResult> {
  const existing = cache.get(repo)
  if (existing) {
    return existing
  }
  const relRes = await fetchJson(
    `https://api.github.com/repos/${repo}/releases/latest`,
  )
  let tagName = relRes.ok ? readJsonField(relRes.data, 'tag_name') : undefined
  if (!tagName && relRes.status === 404) {
    const tagsRes = await fetchJson(
      `https://api.github.com/repos/${repo}/tags?per_page=1`,
    )
    if (tagsRes.ok && Array.isArray(tagsRes.data) && tagsRes.data.length > 0) {
      tagName = readJsonField(tagsRes.data[0], 'name')
    }
  }
  const resolved: CachedTagResult = tagName
    ? { ok: true, tag: tagName }
    : { ok: false, error: relRes.error ?? `HTTP ${relRes.status}` }
  cache.set(repo, resolved)
  return resolved
}

async function fetchIssueState(
  entry: LawUpstreamMetadata,
  fetchJson: UpstreamJsonFetcher,
): Promise<{ state?: string; error?: string }> {
  if (typeof entry.issue !== 'number') {
    return {}
  }
  const res = await fetchJson(
    `https://api.github.com/repos/${entry.repo}/issues/${entry.issue}`,
  )
  const state = res.ok ? readJsonField(res.data, 'state') : undefined
  return state ? { state } : { error: res.error ?? `HTTP ${res.status}` }
}

function classifyAuditEntry(
  entry: LawUpstreamMetadata,
  latest: CachedTagResult,
  issue: { state?: string; error?: string },
): UpstreamAuditResult {
  let status: UpstreamAuditStatus = 'active'
  let recommendation = `Workaround still current at ${entry.checkedTag}.`
  if (!latest.ok && (typeof entry.issue !== 'number' || issue.error)) {
    status = 'fetch-error'
    recommendation = `Could not query upstream (${latest.error ?? issue.error}); re-run with network/GITHUB_TOKEN.`
  } else if (entry.kind === 'issue' && issue.state === 'closed') {
    status = 'potentially-expired'
    recommendation = `Upstream issue ${entry.repo}#${entry.issue} is closed; verify whether "${entry.lawId}" can be retired or narrowed.`
  } else if (latest.tag && isTagNewer(latest.tag, entry.checkedTag)) {
    status = 'needs-recheck'
    recommendation = `Upstream ${entry.repo} released ${latest.tag} (checked at ${entry.checkedTag}); re-verify "${entry.lawId}" and bump checkedTag.`
  }
  return {
    lawId: entry.lawId,
    file: entry.file,
    repo: entry.repo,
    issue: entry.issue,
    checkedTag: entry.checkedTag,
    ...(latest.tag ? { latestTag: latest.tag } : {}),
    ...(issue.state ? { issueState: issue.state } : {}),
    status,
    recommendation,
    sourceUrl: entry.sourceUrl,
  }
}

export async function runLawUpstreamAudit(
  entries: readonly LawUpstreamMetadata[],
  fetchJson: UpstreamJsonFetcher = defaultFetchJson,
): Promise<UpstreamAuditSummary> {
  const latestTagCache = new Map<string, CachedTagResult>()
  const results: UpstreamAuditResult[] = []
  let expiredCount = 0
  let recheckCount = 0
  let errorCount = 0
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const latest = await fetchLatestTagCached(
      entry.repo,
      latestTagCache,
      fetchJson,
    )
    const issue = await fetchIssueState(entry, fetchJson)
    const item = classifyAuditEntry(entry, latest, issue)
    results.push(item)
    if (item.status === 'potentially-expired') {
      expiredCount += 1
    } else if (item.status === 'needs-recheck') {
      recheckCount += 1
    } else if (item.status === 'fetch-error') {
      errorCount += 1
    }
  }
  return {
    ok: expiredCount === 0 && errorCount === 0,
    auditedCount: results.length,
    expiredCount,
    recheckCount,
    errorCount,
    results,
  }
}
