export interface RemoteCiPendingPush {
  readonly branch: string
  readonly sha: string
  readonly delivery?: string | undefined
  readonly protectionsRestored?: boolean | null | undefined
}

export interface RemoteCiTarget {
  readonly branch: string
  readonly pendingSha?: string | undefined
  readonly revision: string
}

export interface RemoteCiTargetFacts {
  readonly currentBranch: string
  readonly localSha: string
  readonly pending: RemoteCiPendingPush | undefined
  readonly pendingIsAncestor?: boolean | undefined
  readonly remoteSha: string
  readonly requestedBranch?: string | undefined
}

const GITHUB_SCP_PREFIX = 'git@github.com:'

export function buildRemoteCiLsRemoteArgs(
  originUrl: string,
  branch: string,
): string[] {
  return ['ls-remote', '--heads', originUrl, `refs/heads/${branch}`]
}

function parseRemoteCiGitHubPath(pathname: string): string | undefined {
  const withoutTrailingSlash = pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname
  const parts = withoutTrailingSlash.split('/')
  const owner = parts[1]
  const rawRepo = parts[2]
  const repo = rawRepo?.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo
  return parts.length === 3 &&
    owner &&
    repo &&
    /^[A-Za-z0-9.-]+$/.test(owner) &&
    /^[A-Za-z0-9_.-]+$/.test(repo)
    ? `${owner}/${repo}`
    : undefined
}

export function parseRemoteCiGitHubPushUrl(
  originUrl: string,
): string | undefined {
  if (originUrl.startsWith(GITHUB_SCP_PREFIX)) {
    return parseRemoteCiGitHubPath(
      `/${originUrl.slice(GITHUB_SCP_PREFIX.length)}`,
    )
  }
  let parsed: URL
  try {
    parsed = new URL(originUrl)
  } catch {
    return undefined
  }
  if (
    parsed.hostname !== 'github.com' ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    return undefined
  }
  const validTransport =
    (parsed.protocol === 'https:' && !parsed.username) ||
    (parsed.protocol === 'ssh:' && parsed.username === 'git')
  return validTransport ? parseRemoteCiGitHubPath(parsed.pathname) : undefined
}

export function resolveRemoteCiTarget(
  facts: RemoteCiTargetFacts,
): RemoteCiTarget {
  const branch = facts.requestedBranch ?? facts.currentBranch
  const pending = facts.pending?.branch === branch ? facts.pending : undefined
  const isCommitSha = (value: string) => /^[a-f0-9]{40}$/.test(value)
  const staleReceipt = pending !== undefined && pending.sha !== facts.remoteSha
  const replacedHistory =
    staleReceipt &&
    facts.pendingIsAncestor === false &&
    pending.delivery === 'delivered' &&
    pending.protectionsRestored === true
  if (
    !branch ||
    facts.currentBranch !== branch ||
    !isCommitSha(facts.localSha) ||
    !isCommitSha(facts.remoteSha) ||
    facts.localSha !== facts.remoteSha ||
    (staleReceipt && facts.pendingIsAncestor !== true && !replacedHistory)
  ) {
    throw new Error(
      'CI gates blocked. Where: remote revision proof. Saw: the branch, local HEAD, origin target, or pending receipt did not form one pushed lineage; wanted one exact pushed revision. Fix: checkout the pushed branch, push HEAD to its origin branch, and retry remote verification.',
    )
  }
  const target = {
    __proto__: null,
    branch,
    ...(pending ? { pendingSha: pending.sha } : {}),
    revision: facts.remoteSha,
  } satisfies RemoteCiTarget & { readonly __proto__: null }
  return target
}
