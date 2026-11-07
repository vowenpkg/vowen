import { groupHistoryChanges } from './group.mts'
import type { HistoryChange, HistoryGroup } from './group.mts'
import { findHistoryReleaseBoundary } from './release-boundary.mts'
import type { HistoryReleaseTag } from './release-boundary.mts'

export interface HistoryPlanInput {
  readonly mode: 'squash' | 'consolidate'
  readonly tip: string
  readonly commits: readonly HistoryChange[]
  readonly tags: readonly HistoryReleaseTag[]
  readonly releaseSourceShas?: readonly string[] | undefined
  readonly shallow: boolean
  readonly tagsVerified: boolean
  readonly maxStageCommits?: number | undefined
}

export interface HistoryPlanStage {
  readonly base: string
  readonly tip: string
  readonly groups: readonly HistoryGroup[]
  readonly commits: readonly HistoryChange[]
}

export interface HistoryPlan {
  readonly originalTip: string
  readonly base?: string | undefined
  readonly groups: readonly HistoryGroup[]
  readonly stages: readonly HistoryPlanStage[]
  readonly protectedTags: readonly HistoryReleaseTag[]
  readonly reason?: string | undefined
}

function unchangedHistoryPlan(
  originalTip: string,
  protectedTags: readonly HistoryReleaseTag[],
  reason: string,
  options: { base?: string | undefined } = {},
): HistoryPlan {
  return {
    originalTip,
    ...(options.base === undefined ? {} : { base: options.base }),
    groups: [],
    stages: [],
    protectedTags,
    reason,
  }
}

function firstParentHistory(
  tip: string,
  commits: readonly HistoryChange[],
): HistoryChange[] | undefined {
  const bySha = new Map(commits.map(commit => [commit.sha, commit]))
  const reverse: HistoryChange[] = []
  const visited = new Set<string>()
  let current: string | undefined = tip
  while (current !== undefined) {
    if (visited.has(current)) {
      return undefined
    }
    const commit = bySha.get(current)
    if (commit === undefined) {
      return undefined
    }
    visited.add(current)
    reverse.push(commit)
    current = commit.parents[0]
  }
  reverse.reverse()
  return reverse
}

function allReachableHistory(
  tip: string,
  commits: readonly HistoryChange[],
): HistoryChange[] | undefined {
  const bySha = new Map(commits.map(commit => [commit.sha, commit]))
  const states = new Map<string, 'visiting' | 'visited'>()
  const ordered: HistoryChange[] = []
  const pending: Array<{
    readonly sha: string
    readonly expanded: boolean
  }> = [{ sha: tip, expanded: false }]
  while (pending.length > 0) {
    const entry = pending.pop()!
    const state = states.get(entry.sha)
    if (entry.expanded) {
      states.set(entry.sha, 'visited')
      ordered.push(bySha.get(entry.sha)!)
      continue
    }
    if (state === 'visited') {
      continue
    }
    if (state === 'visiting') {
      return undefined
    }
    const commit = bySha.get(entry.sha)
    if (commit === undefined) {
      return undefined
    }
    states.set(entry.sha, 'visiting')
    pending.push({ sha: entry.sha, expanded: true })
    for (let index = commit.parents.length - 1; index >= 0; index -= 1) {
      pending.push({ sha: commit.parents[index]!, expanded: false })
    }
  }
  return ordered
}

function squashHistoryGroup(commits: readonly HistoryChange[]): HistoryGroup {
  const last = commits.at(-1)!
  return {
    commits,
    message: commits.map(commit => commit.message.trim()).join('\n\n'),
    tree: last.tree,
  }
}

function planSquashHistory(input: HistoryPlanInput): HistoryPlan {
  const allHistory = allReachableHistory(input.tip, input.commits)
  if (allHistory === undefined) {
    return unchangedHistoryPlan(
      input.tip,
      [],
      'Complete reachable commit history is required.',
    )
  }
  const protectedCommits = new Set(allHistory.map(commit => commit.sha))
  const protectedTags = input.tags.filter(tag =>
    protectedCommits.has(tag.commitSha),
  )
  if (allHistory.length < 2) {
    return unchangedHistoryPlan(
      input.tip,
      protectedTags,
      'History has fewer than two reachable commits.',
    )
  }
  return {
    originalTip: input.tip,
    groups: [squashHistoryGroup(allHistory)],
    stages: [],
    protectedTags,
  }
}

export function planRepositoryHistory(input: HistoryPlanInput): HistoryPlan {
  if (input.shallow || !input.tagsVerified) {
    return unchangedHistoryPlan(
      input.tip,
      [],
      'Complete history and verified release tags are required.',
    )
  }
  if (input.mode === 'squash') {
    return planSquashHistory(input)
  }

  const boundaryResult = findHistoryReleaseBoundary({
    tip: input.tip,
    commits: input.commits,
    tags: input.tags,
    sourceShas: input.releaseSourceShas,
    shallow: input.shallow,
    tagsVerified: input.tagsVerified,
  })
  if (boundaryResult.boundary === undefined) {
    return unchangedHistoryPlan(
      input.tip,
      boundaryResult.protectedTags,
      boundaryResult.reason ?? 'A verified release boundary is required.',
    )
  }
  return planConsolidatedHistory(input, boundaryResult)
}

function planConsolidatedHistory(
  input: HistoryPlanInput,
  boundaryResult: ReturnType<typeof findHistoryReleaseBoundary>,
): HistoryPlan {
  const boundary = boundaryResult.boundary!
  const firstParent = firstParentHistory(input.tip, input.commits)
  const boundaryIndex =
    firstParent?.findIndex(commit => commit.sha === boundary) ?? -1
  if (firstParent === undefined || boundaryIndex < 0) {
    return unchangedHistoryPlan(
      input.tip,
      boundaryResult.protectedTags,
      'Release boundary is not on the complete first-parent history.',
    )
  }

  const suffix = firstParent.slice(boundaryIndex + 1)
  const maxStageCommits = input.maxStageCommits ?? 15
  if (!Number.isInteger(maxStageCommits) || maxStageCommits < 2) {
    return unchangedHistoryPlan(
      input.tip,
      boundaryResult.protectedTags,
      'Stage size must be an integer of at least two commits.',
    )
  }
  const stages = collectHistoryStages(
    suffix,
    boundary,
    boundaryResult.protectedTags,
    input.releaseSourceShas ?? [],
    maxStageCommits,
  )
  const groups = stages.flatMap(stage => stage.groups)
  if (groups.length === 0) {
    return unchangedHistoryPlan(
      input.tip,
      boundaryResult.protectedTags,
      'No eligible adjacent changes can be combined.',
      { base: suffix.at(-1)?.sha ?? boundary },
    )
  }
  return {
    originalTip: input.tip,
    base: latestMerge(suffix) ?? boundary,
    groups,
    stages,
    protectedTags: boundaryResult.protectedTags,
  }
}

function latestMerge(commits: readonly HistoryChange[]): string | undefined {
  for (let index = commits.length - 1; index >= 0; index -= 1) {
    if (commits[index]!.parents.length > 1) {
      return commits[index]!.sha
    }
  }
  return undefined
}

function collectHistoryStages(
  commits: readonly HistoryChange[],
  initialBase: string,
  protectedTags: readonly HistoryReleaseTag[],
  sourceShas: readonly string[],
  maxStageCommits: number,
): HistoryPlanStage[] {
  const sourceAnchors = new Set(sourceShas)
  const tagAnchors = new Set(protectedTags.map(tag => tag.commitSha))
  const stages: HistoryPlanStage[] = []
  let segment: HistoryChange[] = []
  let base = initialBase
  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index]!
    if (isHistoryAnchor(commit, sourceAnchors, tagAnchors)) {
      stages.push(...planHistorySegment(base, segment, maxStageCommits))
      segment = []
      base = commit.sha
      continue
    }
    segment.push(commit)
  }
  stages.push(...planHistorySegment(base, segment, maxStageCommits))
  return stages
}

function isHistoryAnchor(
  commit: HistoryChange,
  sourceAnchors: ReadonlySet<string>,
  tagAnchors: ReadonlySet<string>,
): boolean {
  return (
    commit.parents.length > 1 ||
    sourceAnchors.has(commit.sha) ||
    tagAnchors.has(commit.sha)
  )
}

function planHistorySegment(
  base: string,
  commits: readonly HistoryChange[],
  maxStageCommits: number,
): HistoryPlanStage[] {
  if (commits.length === 0) {
    return []
  }
  const stages: HistoryPlanStage[] = []
  for (let offset = 0; offset < commits.length; offset += maxStageCommits) {
    const chunk = commits.slice(offset, offset + maxStageCommits)
    const groups = groupHistoryChanges(chunk)
    const last = chunk.at(-1)!
    if (groups.length >= chunk.length) {
      base = last.sha
      continue
    }
    stages.push({
      base,
      tip: last.sha,
      commits: chunk,
      groups,
    })
    base = last.sha
  }
  return stages
}
