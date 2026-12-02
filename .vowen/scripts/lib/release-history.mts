import { REPO_ROOT } from '../paths.mts'
import { runCapture } from '../registry/shared.mts'

export interface PublishedReleaseSource {
  sha: string
  version: string
}

export type PublishedReleaseSourceRead =
  | { reachable: false }
  | { reachable: true; release: PublishedReleaseSource | undefined }

interface StableVersion {
  major: number
  minor: number
  patch: number
  version: string
}

const FETCH_DEPTHS = [32, 64, 128, 256, 512, 1024, 2048, 4096] as const

function parseVersionCore(version: string): StableVersion | undefined {
  // Three numeric core fields, followed by an optional SemVer prerelease.
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version)
  if (!match) {
    return undefined
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    version: `${match[1]}.${match[2]}.${match[3]}`,
  }
}

function isCommitSha(value: string): boolean {
  return /^[a-f\d]{40}$/i.test(value)
}

function compareStableVersions(a: StableVersion, b: StableVersion): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

export function selectPreviousSameMajorVersion(
  currentVersion: string,
  publishedVersions: readonly string[],
): string | undefined {
  const current = parseVersionCore(currentVersion)
  if (!current) {
    return undefined
  }
  const currentIsPrerelease = currentVersion !== current.version
  let selected: StableVersion | undefined
  for (const version of publishedVersions) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      continue
    }
    const candidate = parseVersionCore(version)
    if (
      !candidate ||
      candidate.major !== current.major ||
      compareStableVersions(candidate, current) > (currentIsPrerelease ? -1 : 0)
    ) {
      continue
    }
    if (!selected || compareStableVersions(candidate, selected) > 0) {
      selected = candidate
    }
  }
  return selected?.version
}

async function isAncestor(
  ancestor: string,
  descendant: string,
  cwd: string,
): Promise<boolean> {
  const result = await runCapture(
    'git',
    ['merge-base', '--is-ancestor', ancestor, descendant],
    cwd,
  )
  return result.code === 0
}

async function hasCommit(sha: string, cwd: string): Promise<boolean> {
  const result = await runCapture(
    'git',
    ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`],
    cwd,
  )
  return result.code === 0
}

async function fetchCommit(
  sha: string,
  depth: number,
  cwd: string,
): Promise<boolean> {
  const result = await runCapture(
    'git',
    ['fetch', '--quiet', '--no-tags', `--depth=${depth}`, 'origin', sha],
    cwd,
  )
  return result.code === 0
}

async function needsHistoryHydration(
  currentVersion: string,
  cwd: string,
): Promise<boolean | undefined> {
  if (!parseVersionCore(currentVersion)) {
    return undefined
  }
  const shallow = await runCapture(
    'git',
    ['rev-parse', '--is-shallow-repository'],
    cwd,
  )
  return shallow.code === 0 ? shallow.stdout.trim() === 'true' : false
}

export async function ensurePublishedReleaseHistory(config: {
  currentVersion: string
  cwd?: string | undefined
  readSource: () => Promise<PublishedReleaseSourceRead>
}): Promise<boolean> {
  const cwd = config.cwd ?? REPO_ROOT
  const hydrationNeeded = await needsHistoryHydration(
    config.currentVersion,
    cwd,
  )
  if (hydrationNeeded === undefined) {
    return false
  }
  if (!hydrationNeeded) {
    return true
  }

  const head = await runCapture('git', ['rev-parse', 'HEAD'], cwd)
  const targetHead = head.stdout.trim()
  if (head.code !== 0 || !isCommitSha(targetHead)) {
    return false
  }
  const source = await config.readSource()
  if (!source.reachable) {
    return false
  }
  if (!source.release) {
    return true
  }
  const releaseSha = source.release.sha.toLowerCase()
  if (!isCommitSha(releaseSha)) {
    return false
  }
  if (
    (await hasCommit(releaseSha, cwd)) &&
    (await isAncestor(releaseSha, targetHead, cwd))
  ) {
    return true
  }
  if (!(await fetchCommit(releaseSha, 1, cwd))) {
    return false
  }
  for (const depth of FETCH_DEPTHS) {
    if (await isAncestor(releaseSha, targetHead, cwd)) {
      return true
    }
    if (!(await fetchCommit(targetHead, depth, cwd))) {
      return false
    }
  }
  return await isAncestor(releaseSha, targetHead, cwd)
}
