import type { WorktreeCommand } from './safety.mts'
import {
  exactLandingObjectId,
  landingManifestRestoresSourcePreimage,
  landingManifestsEqual,
  readLandingHistory,
  readLandingManifest,
} from './landing-history.mts'
import type { LandingCommit, LandingHistoryConfig } from './landing-history.mts'

const MAX_LANDING_COMMITS = 200
const MAX_ANCESTRY_COMMIT_BYTES = 1024 * 1024

// Only commit header parents count; message text cannot establish ancestry.
const PARENT_HEADER = /^parent (?<parent>[a-f0-9]{40}|[a-f0-9]{64})$/u

export interface LandedWorktreeConfig {
  deadline: number
  head: string
  repoRoot: string
  run: WorktreeCommand
  targetRef: string
}

async function inspectHistoricalLanding(
  config: LandingHistoryConfig,
  head: string,
  sourceManifests: ReadonlyArray<readonly string[]>,
  targetCommit: string,
): Promise<'landed' | 'unlanded' | 'unverified'> {
  const targetHistory = await readLandingHistory(config, MAX_LANDING_COMMITS, [
    '--first-parent',
    targetCommit,
    '--not',
    head,
  ])
  if (!targetHistory?.length) {
    return 'unverified'
  }
  let sourceIndex = 0
  for (let index = 0; index < targetHistory.length; index += 1) {
    if (Date.now() >= config.deadline) {
      return 'unverified'
    }
    const target = targetHistory[index]!
    const manifest = await readLandingManifest(config, target, {
      firstParent: true,
    })
    if (!manifest) {
      return 'unverified'
    }
    if (
      manifest.length > 0 &&
      landingManifestsEqual(sourceManifests[sourceIndex]!, manifest)
    ) {
      sourceIndex += 1
      if (sourceIndex === sourceManifests.length) {
        return Date.now() < config.deadline ? 'landed' : 'unverified'
      }
      continue
    }
    if (
      sourceManifests
        .slice(sourceIndex)
        .some(sourceManifest =>
          landingManifestRestoresSourcePreimage(sourceManifest, manifest),
        )
    ) {
      return 'unlanded'
    }
  }
  return Date.now() < config.deadline ? 'unlanded' : 'unverified'
}

async function readSourceManifests(
  config: LandingHistoryConfig,
  commits: readonly LandingCommit[],
): Promise<ReadonlyArray<readonly string[]> | undefined> {
  const manifests: Array<readonly string[]> = []
  for (let index = 0; index < commits.length; index += 1) {
    const manifest = await readLandingManifest(config, commits[index]!)
    if (!manifest?.length) {
      return undefined
    }
    manifests.push(manifest)
  }
  return manifests
}

async function inspectAggregateCurrentTree(
  config: LandedWorktreeConfig,
  commits: readonly LandingCommit[],
  head: string,
  targetCommit: string,
  targetTree: string,
): Promise<'landed' | 'unlanded' | 'unverified'> {
  if (
    Date.now() >= config.deadline ||
    commits[0]?.sha !== head ||
    commits.some(
      (commit, index) =>
        commit.parents.length !== 1 ||
        (index + 1 < commits.length &&
          commit.parents[0] !== commits[index + 1]!.sha),
    )
  ) {
    return 'unverified'
  }
  const firstParent = commits.at(-1)?.parents[0]
  if (!firstParent) {
    return 'unverified'
  }
  const basedOnTarget = await config.run(
    ['merge-base', '--is-ancestor', firstParent, targetCommit],
    config.repoRoot,
  )
  if (basedOnTarget.code !== 0 || Date.now() >= config.deadline) {
    return 'unverified'
  }
  const merged = await config.run(
    [
      'merge-tree',
      '--write-tree',
      `--merge-base=${firstParent}`,
      targetCommit,
      head,
    ],
    config.repoRoot,
  )
  if (Date.now() >= config.deadline || merged.code !== 0) {
    return 'unverified'
  }
  return merged.stdout.trim().split(/\r?\n/u)[0] === targetTree
    ? 'landed'
    : 'unlanded'
}

async function inspectCurrentTargetTree(
  config: LandingHistoryConfig,
  commits: readonly LandingCommit[],
  targetCommit: string,
  targetTree: string,
): Promise<'historical' | 'landed' | 'unlanded' | 'unverified'> {
  let sawConflict = false
  for (let index = 0; index < commits.length; index += 1) {
    if (Date.now() >= config.deadline) {
      return 'unverified'
    }
    const commit = commits[index]!
    const parent = commit.parents[0]
    if (!parent) {
      return 'unverified'
    }
    const merged = await config.run(
      [
        'merge-tree',
        '--write-tree',
        `--merge-base=${parent}`,
        targetCommit,
        commit.sha,
      ],
      config.repoRoot,
    )
    if (
      Date.now() >= config.deadline ||
      (merged.code !== 0 && merged.code !== 1)
    ) {
      return 'unverified'
    }
    if (merged.code === 1) {
      sawConflict = true
      continue
    }
    if (merged.stdout.trim().split(/\r?\n/u)[0] !== targetTree) {
      return 'unlanded'
    }
  }
  return sawConflict ? 'historical' : 'landed'
}

async function readShallowParents(
  config: LandedWorktreeConfig & { root: string },
): Promise<string[]> {
  const { root, repoRoot, run } = config
  const size = await run(['cat-file', '-s', root], repoRoot)
  const bytes = Number(size.stdout.trim())
  if (
    size.code !== 0 ||
    !size.stdout.trim() ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_ANCESTRY_COMMIT_BYTES
  ) {
    return []
  }
  const object = await run(['cat-file', 'commit', root], repoRoot)
  if (object.code !== 0) {
    return []
  }
  const headers = object.stdout.split(/\r?\n\r?\n/u, 1)[0] ?? ''
  const parents: string[] = []
  const lines = headers.split(/\r?\n/u)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const parent = PARENT_HEADER.exec(lines[index]!)?.groups?.['parent']
    if (parent) {
      parents.push(parent)
    }
  }
  return parents
}

export async function hasShallowCommitAncestry(
  config: LandedWorktreeConfig,
): Promise<boolean> {
  const { deadline, head, repoRoot, run, targetRef } = config
  if (Date.now() >= deadline) {
    return false
  }
  const shallow = await run(['rev-parse', '--is-shallow-repository'], repoRoot)
  if (
    Date.now() >= deadline ||
    shallow.code !== 0 ||
    shallow.stdout.trim() !== 'true'
  ) {
    return false
  }
  const listed = await run(
    [
      'rev-list',
      `--max-count=${MAX_LANDING_COMMITS + 1}`,
      '--max-parents=0',
      targetRef,
    ],
    repoRoot,
  )
  if (listed.code !== 0) {
    return false
  }
  const roots = listed.stdout.trim().split(/\r?\n/u).filter(Boolean)
  if (roots.length > MAX_LANDING_COMMITS) {
    return false
  }
  const inspected = new Set<string>()
  for (let index = 0, { length } = roots; index < length; index += 1) {
    const root = roots[index]!
    if (Date.now() >= deadline) {
      return false
    }
    const parents = await readShallowParents({ ...config, root })
    for (
      let parentIndex = 0, { length: parentCount } = parents;
      parentIndex < parentCount;
      parentIndex += 1
    ) {
      const parent = parents[parentIndex]!
      if (inspected.has(parent)) {
        continue
      }
      if (Date.now() >= deadline || inspected.size >= MAX_LANDING_COMMITS) {
        return false
      }
      inspected.add(parent)
      const ancestor = await run(
        ['merge-base', '--is-ancestor', head, parent],
        repoRoot,
      )
      if (Date.now() >= deadline) {
        return false
      }
      if (ancestor.code === 0) {
        return true
      }
    }
  }
  return false
}

export async function inspectLandedWorktree(
  config: LandedWorktreeConfig,
): Promise<'landed' | 'unlanded' | 'unverified'> {
  const { head, repoRoot, run, targetRef } = config
  if (Date.now() >= config.deadline) {
    return 'unverified'
  }
  const resolvedTarget = await run(
    ['rev-parse', '--verify', `${targetRef}^{commit}`],
    repoRoot,
  )
  const targetCommit =
    resolvedTarget.code === 0 && Date.now() < config.deadline
      ? exactLandingObjectId(resolvedTarget.stdout)
      : undefined
  if (!targetCommit) {
    return 'unverified'
  }
  const frozenConfig = { ...config, targetRef: targetCommit }
  if (await hasShallowCommitAncestry(frozenConfig)) {
    return 'landed'
  }
  if (Date.now() >= config.deadline) {
    return 'unverified'
  }
  const commits = await readLandingHistory(config, MAX_LANDING_COMMITS, [
    head,
    '--not',
    targetCommit,
  ])
  if (!commits?.length) {
    return 'unverified'
  }
  const target = await run(
    ['rev-parse', '--verify', `${targetCommit}^{tree}`],
    repoRoot,
  )
  if (
    target.code !== 0 ||
    Date.now() >= config.deadline ||
    !target.stdout.trim()
  ) {
    return 'unverified'
  }
  const aggregateProof = await inspectAggregateCurrentTree(
    config,
    commits,
    head,
    targetCommit,
    target.stdout.trim(),
  )
  if (aggregateProof !== 'unverified') {
    return aggregateProof
  }
  const treeProof = await inspectCurrentTargetTree(
    config,
    commits,
    targetCommit,
    target.stdout.trim(),
  )
  if (treeProof === 'historical') {
    const sourceManifests = await readSourceManifests(config, commits)
    if (!sourceManifests) {
      return 'unverified'
    }
    const historical = await inspectHistoricalLanding(
      config,
      head,
      sourceManifests,
      targetCommit,
    )
    return historical === 'unlanded' ? 'unlanded' : 'unverified'
  }
  return treeProof === 'unlanded' ? 'unlanded' : 'unverified'
}
