import type { WorktreeCommand } from './safety.mts'

const RAW_DIFF_STATUSES: ReadonlySet<string> = new Set(['A', 'D', 'M', 'T'])

export interface LandingCommit {
  readonly parents: readonly string[]
  readonly sha: string
}

export interface LandingHistoryConfig {
  readonly deadline: number
  readonly repoRoot: string
  readonly run: WorktreeCommand
}

function isObjectId(value: string): boolean {
  return (
    (value.length === 40 || value.length === 64) && /^[a-f0-9]+$/u.test(value)
  )
}

export function exactLandingObjectId(raw: string): string | undefined {
  const value = raw.trim()
  return value && !value.includes('\n') && isObjectId(value) ? value : undefined
}

export async function readLandingHistory(
  config: LandingHistoryConfig,
  maxCommits: number,
  revisions: readonly string[],
): Promise<LandingCommit[] | undefined> {
  if (Date.now() >= config.deadline) {
    return undefined
  }
  const listed = await config.run(
    [
      'rev-list',
      '--topo-order',
      '--parents',
      `--max-count=${maxCommits + 1}`,
      ...revisions,
    ],
    config.repoRoot,
  )
  if (listed.code !== 0 || Date.now() >= config.deadline) {
    return undefined
  }
  const lines = listed.stdout.trim().split(/\r?\n/u).filter(Boolean)
  if (lines.length > maxCommits) {
    return undefined
  }
  const commits: LandingCommit[] = []
  const seen = new Set<string>()
  for (let index = 0; index < lines.length; index += 1) {
    const ids = lines[index]!.split(' ')
    if (ids.some(id => !isObjectId(id))) {
      return undefined
    }
    const sha = ids[0]
    if (!sha || seen.has(sha)) {
      return undefined
    }
    seen.add(sha)
    commits.push({ parents: ids.slice(1), sha })
  }
  return commits
}

function isSafeRawDiffOutput(raw: string): boolean {
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index)
    if (code !== 9 && code !== 10 && (code < 32 || code > 126)) {
      return false
    }
  }
  return true
}

function isRawDiffMode(value: string | undefined): boolean {
  return value?.length === 6 && /^[0-7]+$/u.test(value)
}

function isRawDiffLine(line: string): boolean {
  const fields = line.split('\t')
  if (fields.length !== 2 || !fields[1]) {
    return false
  }
  const metadata = fields[0]
  if (!metadata?.startsWith(':')) {
    return false
  }
  const parts = metadata.slice(1).split(' ')
  const oldMode = parts[0]
  const newMode = parts[1]
  const oldBlob = parts[2]
  const newBlob = parts[3]
  const status = parts[4]
  return (
    parts.length === 5 &&
    isRawDiffMode(oldMode) &&
    isRawDiffMode(newMode) &&
    oldBlob !== undefined &&
    isObjectId(oldBlob) &&
    newBlob !== undefined &&
    isObjectId(newBlob) &&
    status !== undefined &&
    RAW_DIFF_STATUSES.has(status)
  )
}

export async function readLandingManifest(
  config: LandingHistoryConfig,
  commit: LandingCommit,
  options: { firstParent?: boolean | undefined } = {},
): Promise<readonly string[] | undefined> {
  const parent =
    options.firstParent || commit.parents.length === 1
      ? commit.parents[0]
      : undefined
  if (!parent || Date.now() >= config.deadline) {
    return undefined
  }
  const diff = await config.run(
    [
      '-c',
      'core.quotePath=true',
      'diff-tree',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      '--no-commit-id',
      '-r',
      '--ignore-submodules=none',
      '--no-ext-diff',
      '--no-textconv',
      '--no-relative',
      '--no-color',
      parent,
      commit.sha,
      '--',
    ],
    config.repoRoot,
  )
  if (
    diff.code !== 0 ||
    Date.now() >= config.deadline ||
    (diff.stdout && !diff.stdout.endsWith('\n')) ||
    !isSafeRawDiffOutput(diff.stdout)
  ) {
    return undefined
  }
  const lines = diff.stdout ? diff.stdout.slice(0, -1).split(/\r?\n/) : []
  return lines.every(isRawDiffLine) ? lines : undefined
}

export function landingManifestsEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => entry === right[index])
  )
}

interface RawDiffState {
  readonly newBlob: string
  readonly newMode: string
  readonly oldBlob: string
  readonly oldMode: string
  readonly path: string
}

function rawDiffState(line: string): RawDiffState | undefined {
  const fields = line.split('\t')
  const metadata = fields[0]?.slice(1).split(' ')
  const path = fields[1]
  const oldMode = metadata?.[0]
  const newMode = metadata?.[1]
  const oldBlob = metadata?.[2]
  const newBlob = metadata?.[3]
  return newBlob && newMode && oldBlob && oldMode && path
    ? { newBlob, newMode, oldBlob, oldMode, path }
    : undefined
}

export function landingManifestRestoresSourcePreimage(
  source: readonly string[],
  target: readonly string[],
): boolean {
  const sourceStates = source.map(rawDiffState)
  const targetStates = target.map(rawDiffState)
  return sourceStates.some(sourceState =>
    targetStates.some(
      targetState =>
        sourceState !== undefined &&
        targetState !== undefined &&
        targetState.path === sourceState.path &&
        targetState.newMode === sourceState.oldMode &&
        targetState.newBlob === sourceState.oldBlob,
    ),
  )
}
