export interface HistoryCommit {
  readonly sha: string
  readonly parents: readonly string[]
}

export interface HistoryReleaseTag {
  readonly ref: string
  readonly objectSha: string
  readonly commitSha: string
}

export interface HistoryReleaseBoundaryInput {
  readonly tip: string
  readonly commits: readonly HistoryCommit[]
  readonly tags: readonly HistoryReleaseTag[]
  readonly sourceShas?: readonly string[] | undefined
  readonly shallow: boolean
  readonly tagsVerified: boolean
}

export interface HistoryReleaseBoundaryResult {
  readonly boundary?: string | undefined
  readonly protectedTags: readonly HistoryReleaseTag[]
  readonly reason?: string | undefined
}

function incompleteBoundary(reason: string): HistoryReleaseBoundaryResult {
  return { protectedTags: [], reason }
}

function reachableCommits(
  tip: string,
  commits: ReadonlyMap<string, HistoryCommit>,
): Set<string> | undefined {
  const reachable = new Set<string>()
  const pending = [tip]
  while (pending.length > 0) {
    const sha = pending.pop()!
    if (reachable.has(sha)) {
      continue
    }
    const commit = commits.get(sha)
    if (commit === undefined) {
      return undefined
    }
    reachable.add(sha)
    pending.push(...commit.parents)
  }
  return reachable
}

export function findHistoryReleaseBoundary(
  input: HistoryReleaseBoundaryInput,
): HistoryReleaseBoundaryResult {
  if (input.shallow) {
    return incompleteBoundary('Commit history is shallow.')
  }
  if (!input.tagsVerified) {
    return incompleteBoundary('Release tags are not verified.')
  }
  const commits = new Map(input.commits.map(commit => [commit.sha, commit]))
  if (!commits.has(input.tip)) {
    return incompleteBoundary('Tip commit is missing.')
  }
  const reachable = reachableCommits(input.tip, commits)
  if (reachable === undefined) {
    return incompleteBoundary('Reachable commit graph is incomplete.')
  }
  const protectedTags = input.tags.filter(tag => reachable.has(tag.commitSha))
  const sourceShas = input.sourceShas ?? []
  const reachableSourceShas = sourceShas.filter(sha => reachable.has(sha))
  if (reachableSourceShas.length !== sourceShas.length) {
    return incompleteBoundary(
      'A published artifact source SHA is not reachable from tip.',
    )
  }
  if (protectedTags.length === 0 && reachableSourceShas.length === 0) {
    return {
      protectedTags,
      reason: 'No published release anchor is reachable from tip.',
    }
  }
  const firstParentChain: string[] = []
  const chainMembers = new Set<string>()
  let current: string | undefined = input.tip
  while (current !== undefined) {
    if (chainMembers.has(current)) {
      return incompleteBoundary('Commit graph contains a cycle.')
    }
    chainMembers.add(current)
    firstParentChain.push(current)
    current = commits.get(current)!.parents[0]
  }
  const anchors = new Set([
    ...protectedTags.map(tag => tag.commitSha),
    ...reachableSourceShas,
  ])
  const foundAnchors = new Set<string>()
  const ancestors = new Set<string>()
  for (let index = firstParentChain.length - 1; index >= 0; index -= 1) {
    const candidate = firstParentChain[index]!
    const pendingAncestors = [candidate]
    while (pendingAncestors.length > 0) {
      const sha = pendingAncestors.pop()!
      if (ancestors.has(sha)) {
        continue
      }
      ancestors.add(sha)
      if (anchors.has(sha)) {
        foundAnchors.add(sha)
      }
      pendingAncestors.push(...commits.get(sha)!.parents)
    }
    if (foundAnchors.size === anchors.size) {
      return { boundary: candidate, protectedTags }
    }
  }
  return incompleteBoundary('Release anchors have no first-parent boundary.')
}
