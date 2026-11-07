import fs from 'node:fs/promises'
import path from 'node:path'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import type { WorktreeCommand } from './safety.mts'

const MAX_EQUIVALENCE_COMMITS = 200
const MAX_COMMIT_BYTES = 1024 * 1024
const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u
const PARENT_HEADER = /^parent (?<parent>[a-f0-9]{40}(?:[a-f0-9]{24})?)$/u
const TREE_HEADER = /^tree (?<tree>[a-f0-9]{40}(?:[a-f0-9]{24})?)$/u

interface CommitStructure {
  readonly parents: readonly string[]
  readonly tree: string
}

export interface CommitEquivalenceConfig {
  readonly deadline: number
  readonly head: string
  readonly repoRoot: string
  readonly run: WorktreeCommand
  readonly targetCommit: string
}

function exactLine(raw: string): string | undefined {
  const line = raw.endsWith('\n') ? raw.slice(0, -1) : raw
  return line && !line.includes('\n') && !line.includes('\r') ? line : undefined
}

function parseHistory(
  raw: string,
  maxCommits: number,
): ReadonlyArray<readonly string[]> | undefined {
  if (!raw.endsWith('\n')) {
    return undefined
  }
  const lines = raw.slice(0, -1).split(/\r?\n/)
  if (!lines.length || lines.length > maxCommits) {
    return undefined
  }
  const seen = new Set<string>()
  const history: Array<readonly string[]> = []
  for (let index = 0; index < lines.length; index += 1) {
    const ids = lines[index]!.split(' ')
    const commit = ids[0]
    if (!commit || ids.some(id => !OBJECT_ID.test(id)) || seen.has(commit)) {
      return undefined
    }
    seen.add(commit)
    history.push(ids)
  }
  return history
}

function parseCommitStructure(raw: string): CommitStructure | undefined {
  const headerEnd = raw.search(/\r?\n\r?\n/u)
  if (headerEnd < 0) {
    return undefined
  }
  const lines = raw.slice(0, headerEnd).split(/\r?\n/u)
  let tree: string | undefined
  const parents: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const parsedTree = TREE_HEADER.exec(line)?.groups?.['tree']
    if (parsedTree) {
      if (tree) {
        return undefined
      }
      tree = parsedTree
      continue
    }
    const parent = PARENT_HEADER.exec(line)?.groups?.['parent']
    if (parent) {
      parents.push(parent)
      continue
    }
    if (line.startsWith('tree ') || line.startsWith('parent ')) {
      return undefined
    }
  }
  return tree ? { parents, tree } : undefined
}

async function readCommitStructure(
  config: CommitEquivalenceConfig,
  commit: string,
): Promise<CommitStructure | undefined> {
  if (Date.now() >= config.deadline) {
    return undefined
  }
  const size = await config.run(
    ['--no-replace-objects', 'cat-file', '-s', commit],
    config.repoRoot,
  )
  const bytes = Number(exactLine(size.stdout))
  if (
    size.code !== 0 ||
    Date.now() >= config.deadline ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_COMMIT_BYTES
  ) {
    return undefined
  }
  const object = await config.run(
    ['--no-replace-objects', 'cat-file', 'commit', commit],
    config.repoRoot,
  )
  return object.code === 0 &&
    Date.now() < config.deadline &&
    Buffer.byteLength(object.stdout) === bytes
    ? parseCommitStructure(object.stdout)
    : undefined
}

async function repositoryHasGrafts(
  config: CommitEquivalenceConfig,
): Promise<boolean | undefined> {
  const located = await config.run(
    [
      '--no-replace-objects',
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'info/grafts',
    ],
    config.repoRoot,
  )
  const graftPath = exactLine(located.stdout)
  if (located.code !== 0 || Date.now() >= config.deadline || !graftPath) {
    return undefined
  }
  try {
    const metadata = await fs.stat(
      path.isAbsolute(graftPath)
        ? graftPath
        : path.resolve(config.repoRoot, graftPath),
    )
    return metadata.size > 0
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? false
      : undefined
  }
}

async function repositoryAllowsEquivalence(
  config: CommitEquivalenceConfig,
): Promise<boolean> {
  if (Date.now() >= config.deadline) {
    return false
  }
  if (getEnvValue('GIT_GRAFT_FILE')) {
    return false
  }
  const shallow = await config.run(
    ['--no-replace-objects', 'rev-parse', '--is-shallow-repository'],
    config.repoRoot,
  )
  return !(
    shallow.code !== 0 ||
    Date.now() >= config.deadline ||
    exactLine(shallow.stdout) !== 'false' ||
    (await repositoryHasGrafts(config)) !== false ||
    Date.now() >= config.deadline
  )
}

async function readExclusiveSourceStructure(
  config: CommitEquivalenceConfig,
): Promise<CommitStructure | undefined> {
  const sourceHistory = await config.run(
    [
      '--no-replace-objects',
      'rev-list',
      '--topo-order',
      '--parents',
      `--max-count=${MAX_EQUIVALENCE_COMMITS + 1}`,
      config.head,
      '--not',
      config.targetCommit,
    ],
    config.repoRoot,
  )
  const sourceCommits =
    sourceHistory.code === 0 && Date.now() < config.deadline
      ? parseHistory(sourceHistory.stdout, MAX_EQUIVALENCE_COMMITS)
      : undefined
  if (
    sourceCommits?.length !== 1 ||
    sourceCommits[0]?.[0] !== config.head ||
    sourceCommits[0]?.length !== 2
  ) {
    return undefined
  }
  const source = await readCommitStructure(config, config.head)
  return source?.parents.length === 1 &&
    source.parents[0] === sourceCommits[0]?.[1]
    ? source
    : undefined
}

async function readTargetHistory(
  config: CommitEquivalenceConfig,
  sourceParent: string,
): Promise<ReadonlyArray<readonly string[]> | undefined> {
  const targetHistory = await config.run(
    [
      '--no-replace-objects',
      'rev-list',
      '--topo-order',
      '--parents',
      `--max-count=${MAX_EQUIVALENCE_COMMITS + 1}`,
      config.targetCommit,
      '--not',
      sourceParent,
    ],
    config.repoRoot,
  )
  return targetHistory.code === 0 && Date.now() < config.deadline
    ? parseHistory(targetHistory.stdout, MAX_EQUIVALENCE_COMMITS)
    : undefined
}

function commitStructuresEqual(
  source: CommitStructure,
  candidate: CommitStructure | undefined,
): boolean {
  return (
    candidate?.tree === source.tree &&
    candidate.parents.length === source.parents.length &&
    candidate.parents.every(
      (parent, parentIndex) => parent === source.parents[parentIndex],
    )
  )
}

export async function hasExactCommitEquivalent(
  config: CommitEquivalenceConfig,
): Promise<boolean> {
  if (
    !(await repositoryAllowsEquivalence(config)) ||
    Date.now() >= config.deadline
  ) {
    return false
  }
  const source = await readExclusiveSourceStructure(config)
  if (!source || Date.now() >= config.deadline) {
    return false
  }
  const targetCommits = await readTargetHistory(config, source.parents[0]!)
  if (!targetCommits) {
    return false
  }
  for (let index = 0; index < targetCommits.length; index += 1) {
    const candidate = targetCommits[index]!
    if (
      candidate.length !== 2 ||
      candidate[1] !== source.parents[0] ||
      Date.now() >= config.deadline
    ) {
      continue
    }
    if (
      commitStructuresEqual(
        source,
        await readCommitStructure(config, candidate[0]!),
      )
    ) {
      return Date.now() < config.deadline
    }
  }
  return false
}
