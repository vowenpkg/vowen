/**
 * @file Validate and persist the identity and path scope of agent worktrees.
 */

import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { gitSync } from '../../git/exec.mts'

const METADATA_FILE = 'keel-agent-worktree.json'
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface AgentWorktreeScope {
  readonly version: 1
  readonly actorId?: string | undefined
  readonly agent: string
  readonly feature: string
  readonly paths: readonly string[]
}

function gitPath(repo: string, arg: string): string | undefined {
  const result = gitSync(['rev-parse', '--path-format=absolute', arg], {
    cwd: repo,
  })
  if (result.status !== 0) {
    return undefined
  }
  const output = String(result.stdout ?? '').trim()
  return output ? path.resolve(repo, output) : undefined
}

function worktreeGitDirectory(repo: string): string | undefined {
  const gitDirectory = gitPath(repo, '--git-dir')
  const commonDirectory = gitPath(repo, '--git-common-dir')
  if (!gitDirectory || !commonDirectory) {
    return undefined
  }
  try {
    const canonicalGitDirectory = realpathSync(gitDirectory)
    return canonicalGitDirectory === realpathSync(commonDirectory)
      ? undefined
      : canonicalGitDirectory
  } catch {
    return undefined
  }
}

export function isLinkedAgentWorktree(repo: string): boolean {
  return worktreeGitDirectory(repo) !== undefined
}

function isAgentWorktreeScope(value: unknown): value is AgentWorktreeScope {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    record['version'] === 1 &&
    (record['actorId'] === undefined ||
      (typeof record['actorId'] === 'string' &&
        /^[0-9a-f]{16}$/.test(record['actorId']))) &&
    typeof record['agent'] === 'string' &&
    NAME_PATTERN.test(record['agent']) &&
    typeof record['feature'] === 'string' &&
    NAME_PATTERN.test(record['feature']) &&
    Array.isArray(record['paths']) &&
    record['paths'].length > 0 &&
    record['paths'].every(
      entry => typeof entry === 'string' && isValidScopePath(entry),
    )
  )
}

export function isValidWorktreeName(value: string): boolean {
  return NAME_PATTERN.test(value)
}

export function normalizeScopePath(value: string): string {
  const normalized = normalizePath(value)
  if (!isValidScopePath(normalized)) {
    throw new Error(
      `Invalid worktree scope. Where: --scope. Saw: ${value}; wanted: a repo-relative file or directory without traversal or wildcards. Fix: pass one or more narrow paths such as src/client.mts or test/client.`,
    )
  }
  return normalizePath(normalized).replace(/^\.\//u, '')
}

function isValidScopePath(value: string): boolean {
  const normalized = normalizePath(value)
  if (
    value !== normalized ||
    normalized.length === 0 ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[a-z]:/iu.test(normalized) ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.includes('*') ||
    normalized.includes('?') ||
    normalized.includes('[') ||
    normalized.includes(']')
  ) {
    return false
  }
  const segments = normalized.split('/')
  return segments.every(
    segment =>
      segment.length > 0 &&
      segment !== '.' &&
      segment !== '..' &&
      segment !== '.git',
  )
}

export function validateAgentWorktreeScope(
  agent: string,
  feature: string,
  paths: readonly string[],
): AgentWorktreeScope {
  if (!isValidWorktreeName(agent)) {
    throw new Error(
      'Invalid agent name. Where: --agent. Saw: an unsupported name; wanted: a lowercase alias joined by hyphens. Fix: pass a name such as maple.',
    )
  }
  if (!isValidWorktreeName(feature)) {
    throw new Error(
      'Invalid feature name. Where: feature argument. Saw: an unsupported name; wanted: a lowercase feature slug joined by hyphens. Fix: pass a name such as keel-cli-release.',
    )
  }
  if (paths.length === 0) {
    throw new Error(
      'Missing worktree scope. Where: --scope. Saw: no allowed paths; wanted: one or more repo-relative feature paths. Fix: pass --scope <path> for every feature area.',
    )
  }
  const scopes = paths.map(normalizeScopePath).toSorted()
  return {
    version: 1,
    agent,
    feature,
    paths: [...new Set(scopes)],
  }
}

export function isPathInAgentWorktreeScope(
  repoRelativePath: string,
  paths: readonly string[],
): boolean {
  const normalizedInput = normalizePath(repoRelativePath)
  if (
    !normalizedInput ||
    normalizedInput.startsWith('/') ||
    normalizedInput.split('/').includes('..')
  ) {
    return false
  }
  const normalized = path.posix.normalize(normalizedInput)
  return paths.some(
    scope => normalized === scope || normalized.startsWith(`${scope}/`),
  )
}

export function pathsOutsideAgentWorktreeScope(
  repoRelativePaths: readonly string[],
  paths: readonly string[],
): string[] {
  return repoRelativePaths.filter(
    repoRelativePath => !isPathInAgentWorktreeScope(repoRelativePath, paths),
  )
}

export function resolveScopedRepoPath(
  repo: string,
  target: string,
): string | undefined {
  const repoRoot = realpathSync(repo)
  let candidate = path.resolve(repo, path.normalize(normalizePath(target)))
  const missingSegments: string[] = []
  let canonicalTarget: string | undefined
  while (!canonicalTarget) {
    try {
      canonicalTarget = path.join(
        realpathSync(candidate),
        ...missingSegments.toReversed(),
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return undefined
      }
      const parent = path.dirname(candidate)
      if (parent === candidate) {
        return undefined
      }
      missingSegments.push(path.basename(candidate))
      candidate = parent
    }
  }
  const relative = path.relative(repoRoot, canonicalTarget)
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined
  }
  return normalizePath(relative)
}

export function readAgentWorktreeScope(
  repo: string,
): AgentWorktreeScope | undefined {
  const gitDirectory = worktreeGitDirectory(repo)
  if (!gitDirectory) {
    return undefined
  }
  let content: string
  try {
    content = readFileSync(path.join(gitDirectory, METADATA_FILE), 'utf8')
  } catch {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return undefined
  }
  return isAgentWorktreeScope(parsed) ? parsed : undefined
}

export function writeAgentWorktreeScope(
  repo: string,
  scope: AgentWorktreeScope,
): void {
  const gitDirectory = worktreeGitDirectory(repo)
  if (!gitDirectory) {
    throw new Error(
      'Worktree metadata cannot be saved. Where: Git directory. Saw: a primary checkout; wanted: a linked worktree. Fix: create the task with pnpm run worktree:create.',
    )
  }
  writeFileSync(
    path.join(gitDirectory, METADATA_FILE),
    `${JSON.stringify(scope, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 },
  )
}
