/**
 * @file Explicit state-machine Copy-on-Write worktree creation and
 *   reproducible build-cache hydration (`target/`, `dist/`, `build/`, `out/`,
 *   and relative-linked `node_modules/`).
 */

import { lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import path from 'node:path'

import {
  cowCloneDirectorySync,
  cowCloneFileSync,
  probeCowSupport,
} from '../../fs/cow.mts'
import type {
  CowDirectoryCloneResult,
  CowProbeResult,
} from '../../fs/cow.mts'
import type { GitSyncResult } from '../../git/exec.mts'
import { createStateMachine } from '../../state-machine.mts'

export type WorktreeCowState =
  | 'probing'
  | 'creating-metadata'
  | 'cloning-tracked'
  | 'materializing-missing'
  | 'refreshing-index'
  | 'hydrating-artifacts'
  | 'fallback-checkout'
  | 'ready'
  | 'failed'

export const WORKTREE_COW_TRANSITIONS: Readonly<
  Record<WorktreeCowState, readonly WorktreeCowState[]>
> = Object.freeze({
  probing: ['creating-metadata', 'fallback-checkout', 'failed'],
  'creating-metadata': ['cloning-tracked', 'fallback-checkout', 'failed'],
  'cloning-tracked': ['materializing-missing', 'fallback-checkout', 'failed'],
  'materializing-missing': [
    'refreshing-index',
    'fallback-checkout',
    'failed',
  ],
  'refreshing-index': ['hydrating-artifacts', 'fallback-checkout', 'failed'],
  'hydrating-artifacts': ['ready', 'failed'],
  'fallback-checkout': ['ready', 'failed'],
  ready: [],
  failed: [],
})

export const REPRODUCIBLE_BUILD_DIRS = [
  'target',
  'dist',
  'build',
  'out',
] as const

export interface CowWorktreeCreateOptions {
  readonly repo: string
  readonly directory: string
  readonly branch: string
  readonly revision: string
  readonly runGit: (cwd: string, args: readonly string[]) => GitSyncResult
  readonly onWorktreeAdded?: (() => void) | undefined
  readonly probe?: ((src: string, dst: string) => CowProbeResult) | undefined
  readonly cloneFile?: ((src: string, dst: string) => void) | undefined
  readonly cloneDir?:
    | ((src: string, dst: string) => CowDirectoryCloneResult)
    | undefined
}

export interface WorktreeCowSummary {
  readonly enabled: boolean
  readonly trackedCloned: number
  readonly hydratedDirs: readonly string[]
  readonly skippedDirs: readonly string[]
  readonly fallbackReason?: string | undefined
}

export interface WorktreeCowOutcome {
  readonly worktreeAdded: boolean
  readonly cow: WorktreeCowSummary
}

function normalizePosix(value: string): string {
  return value.replaceAll('\\', '/')
}

function gitText(result: GitSyncResult): string {
  return String(result.stdout ?? '')
}

function gitError(result: GitSyncResult, cwd: string): Error {
  return new Error(
    `Worktree Git command failed. Where: ${cwd}. Saw: exit ${String(result.status)}; wanted: exit 0. Fix: resolve the Git error and retry. ${String(result.stderr ?? '').trim()}`,
  )
}

function assertGitOk(result: GitSyncResult, cwd: string): string {
  if (result.status !== 0) {
    throw gitError(result, cwd)
  }
  return gitText(result)
}

export function parseDirtyTrackedPaths(porcelainZ: string): Set<string> {
  const dirty = new Set<string>()
  const tokens = porcelainZ.split('\0')
  for (let i = 0, { length } = tokens; i < length; i += 1) {
    const record = tokens[i]
    if (!record || record.length < 4) {
      continue
    }
    const status = record.slice(0, 2)
    const filePath = normalizePosix(record.slice(3))
    dirty.add(filePath)
    if (status.includes('R') || status.includes('C')) {
      const origPath = tokens[i + 1]
      if (origPath) {
        dirty.add(normalizePosix(origPath))
        i += 1
      }
    }
  }
  return dirty
}

export function parseRegularTrackedFiles(lsTreeZ: string): string[] {
  const files: string[] = []
  const records = lsTreeZ.split('\0')
  for (let i = 0, { length } = records; i < length; i += 1) {
    const record = records[i]
    if (!record) {
      continue
    }
    const tab = record.indexOf('\t')
    if (tab < 0) {
      continue
    }
    const header = record.slice(0, tab)
    const filePath = record.slice(tab + 1)
    const parts = header.split(' ')
    const mode = parts[0]
    const type = parts[1]
    if (type === 'blob' && (mode === '100644' || mode === '100755')) {
      files.push(normalizePosix(filePath))
    }
  }
  return files
}

function pointsInsideRepo(
  target: string,
  repoNorm: string,
  realRepoNorm: string,
): boolean {
  if (!path.isAbsolute(target)) {
    return false
  }
  const normalized = normalizePosix(path.resolve(target))
  return (
    normalized === repoNorm ||
    normalized.startsWith(`${repoNorm}/`) ||
    normalized === realRepoNorm ||
    normalized.startsWith(`${realRepoNorm}/`)
  )
}

function inspectDirSymlinks(
  dir: string,
  repoNorm: string,
  realRepoNorm: string,
  recurseScopes: boolean,
): boolean {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      let target: string
      try {
        target = readlinkSync(full)
      } catch {
        return false
      }
      if (pointsInsideRepo(target, repoNorm, realRepoNorm)) {
        return false
      }
    } else if (recurseScopes && entry.isDirectory() && entry.name.startsWith('@')) {
      if (!inspectDirSymlinks(full, repoNorm, realRepoNorm, false)) {
        return false
      }
    }
  }
  return true
}

export function hasNoAbsoluteRepoSymlinks(
  repoRoot: string,
  nodeModulesDir: string,
): boolean {
  let repoNorm: string
  let realRepoNorm: string
  try {
    repoNorm = normalizePosix(path.resolve(repoRoot))
    realRepoNorm = normalizePosix(realpathSync(repoRoot))
  } catch {
    return false
  }
  return inspectDirSymlinks(nodeModulesDir, repoNorm, realRepoNorm, true)
}

function runFallbackWorktreeAdd(
  options: CowWorktreeCreateOptions,
  machine: ReturnType<typeof createStateMachine<WorktreeCowState>>,
  fallbackReason: string,
): WorktreeCowOutcome {
  machine.assertTransition('fallback-checkout', fallbackReason)
  const add = options.runGit(options.repo, [
    'worktree',
    'add',
    '-b',
    options.branch,
    options.directory,
    options.revision,
  ])
  if (add.status !== 0) {
    machine.assertTransition('failed', 'fallback worktree add failed')
    throw gitError(add, options.repo)
  }
  options.onWorktreeAdded?.()
  machine.assertTransition('ready', 'fallback worktree ready')
  return {
    worktreeAdded: true,
    cow: {
      enabled: false,
      trackedCloned: 0,
      hydratedDirs: [],
      skippedDirs: [],
      fallbackReason,
    },
  }
}

function isStrictlyIgnoredDir(
  options: CowWorktreeCreateOptions,
  relDir: string,
): boolean {
  const srcPath = path.join(options.repo, relDir)
  const dstPath = path.join(options.directory, relDir)
  try {
    const srcStat = lstatSync(srcPath)
    if (!srcStat.isDirectory() || srcStat.isSymbolicLink()) {
      return false
    }
  } catch {
    return false
  }
  try {
    lstatSync(dstPath)
    return false
  } catch {
    // Destination must not exist yet.
  }

  const tracked = options.runGit(options.repo, [
    'ls-files',
    '-z',
    '--',
    relDir,
  ])
  if (tracked.status !== 0 || gitText(tracked).length > 0) {
    return false
  }

  const ignored = options.runGit(options.repo, [
    'status',
    '--porcelain=v1',
    '-z',
    '--ignored=matching',
    '--',
    relDir,
  ])
  if (ignored.status !== 0) {
    return false
  }
  const entries = gitText(ignored).split('\0').filter(Boolean)
  if (entries.length === 0) {
    return false
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    if (!entries[i]!.startsWith('!! ')) {
      return false
    }
  }
  return true
}

function collectNodeModulesCandidates(
  options: CowWorktreeCreateOptions,
  dirtyPaths: ReadonlySet<string>,
  trackedFiles: readonly string[],
): string[] {
  if (dirtyPaths.has('pnpm-lock.yaml')) {
    return []
  }
  const candidates: string[] = []
  if (!dirtyPaths.has('package.json')) {
    const rootNm = path.join(options.repo, 'node_modules')
    if (hasNoAbsoluteRepoSymlinks(options.repo, rootNm)) {
      candidates.push('node_modules')
    }
  }
  for (let i = 0, { length } = trackedFiles; i < length; i += 1) {
    const file = trackedFiles[i]!
    if (!file.endsWith('/package.json') || dirtyPaths.has(file)) {
      continue
    }
    const relDir = `${path.posix.dirname(file)}/node_modules`
    if (hasNoAbsoluteRepoSymlinks(options.repo, path.join(options.repo, relDir))) {
      candidates.push(relDir)
    }
  }
  return candidates
}

function hydrateReproducibleDirs(
  options: CowWorktreeCreateOptions,
  dirtyPaths: ReadonlySet<string>,
  trackedFiles: readonly string[],
  cloneDir: (src: string, dst: string) => CowDirectoryCloneResult,
): { hydratedDirs: string[]; skippedDirs: string[] } {
  const hydratedDirs: string[] = []
  const skippedDirs: string[] = []
  const candidates = [
    ...REPRODUCIBLE_BUILD_DIRS,
    ...collectNodeModulesCandidates(options, dirtyPaths, trackedFiles),
  ]

  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const relDir = candidates[i]!
    if (!isStrictlyIgnoredDir(options, relDir)) {
      continue
    }
    const src = path.join(options.repo, relDir)
    const dst = path.join(options.directory, relDir)
    mkdirSync(path.dirname(dst), { recursive: true })
    const res = cloneDir(src, dst)
    if (res.ok) {
      hydratedDirs.push(relDir)
    } else {
      skippedDirs.push(relDir)
    }
  }

  return { hydratedDirs, skippedDirs }
}

function cloneCleanTrackedFiles(
  options: CowWorktreeCreateOptions,
  regularFiles: readonly string[],
  dirtyPaths: ReadonlySet<string>,
  cloneFile: (src: string, dst: string) => void,
): number {
  const createdDirs = new Set<string>()
  let trackedCloned = 0

  for (let i = 0, { length } = regularFiles; i < length; i += 1) {
    const rel = regularFiles[i]!
    if (dirtyPaths.has(rel)) {
      continue
    }
    const src = path.join(options.repo, rel)
    const dst = path.join(options.directory, rel)
    const parent = path.dirname(dst)
    if (!createdDirs.has(parent)) {
      mkdirSync(parent, { recursive: true })
      createdDirs.add(parent)
    }
    try {
      cloneFile(src, dst)
      trackedCloned += 1
    } catch {
      // Let git checkout-index materialize any skipped file.
    }
  }

  return trackedCloned
}

export function createWorktreeWithCow(
  options: CowWorktreeCreateOptions,
): WorktreeCowOutcome {
  const probe = options.probe ?? probeCowSupport
  const cloneFile = options.cloneFile ?? cowCloneFileSync
  const cloneDir = options.cloneDir ?? cowCloneDirectorySync
  const machine = createStateMachine<WorktreeCowState>(
    'probing',
    WORKTREE_COW_TRANSITIONS,
  )

  const probeResult = probe(options.repo, path.dirname(options.directory))
  if (!probeResult.supported) {
    return runFallbackWorktreeAdd(options, machine, probeResult.reason)
  }

  const headCheck = options.runGit(options.repo, [
    'rev-parse',
    '--verify',
    'HEAD^{commit}',
  ])
  if (
    headCheck.status !== 0 ||
    gitText(headCheck).trim() !== options.revision
  ) {
    return runFallbackWorktreeAdd(options, machine, 'revision-mismatch')
  }

  machine.assertTransition('creating-metadata', 'cow worktree metadata')
  const add = options.runGit(options.repo, [
    'worktree',
    'add',
    '--no-checkout',
    '-b',
    options.branch,
    options.directory,
    options.revision,
  ])
  if (add.status !== 0) {
    machine.assertTransition('failed', 'worktree add --no-checkout failed')
    throw gitError(add, options.repo)
  }
  options.onWorktreeAdded?.()

  let dirtyPaths: Set<string>
  let regularFiles: string[]
  let trackedCloned = 0

  try {
    machine.assertTransition('cloning-tracked', 'clone clean tracked files')
    const lsTree = assertGitOk(
      options.runGit(options.repo, ['ls-tree', '-r', '-z', options.revision]),
      options.repo,
    )
    const status = assertGitOk(
      options.runGit(options.repo, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=no',
      ]),
      options.repo,
    )
    dirtyPaths = parseDirtyTrackedPaths(status)
    regularFiles = parseRegularTrackedFiles(lsTree)
    trackedCloned = cloneCleanTrackedFiles(
      options,
      regularFiles,
      dirtyPaths,
      cloneFile,
    )

    machine.assertTransition(
      'materializing-missing',
      'materialize missing tracked entries',
    )
    assertGitOk(
      options.runGit(options.directory, ['read-tree', options.revision]),
      options.directory,
    )
    const missingRaw = assertGitOk(
      options.runGit(options.directory, ['ls-files', '--deleted', '-z']),
      options.directory,
    )
    const missingFiles = missingRaw.split('\0').filter(Boolean)
    const BATCH_SIZE = 200
    for (let i = 0, { length } = missingFiles; i < length; i += BATCH_SIZE) {
      assertGitOk(
        options.runGit(options.directory, [
          'checkout-index',
          '--',
          ...missingFiles.slice(i, i + BATCH_SIZE),
        ]),
        options.directory,
      )
    }

    machine.assertTransition('refreshing-index', 'refresh worktree index')
    assertGitOk(
      options.runGit(options.directory, ['update-index', '-q', '--refresh']),
      options.directory,
    )
  } catch (error) {
    machine.assertTransition('fallback-checkout', 'recover via git checkout')
    const checkout = options.runGit(options.directory, [
      'checkout',
      '--force',
      options.revision,
    ])
    if (checkout.status !== 0) {
      machine.assertTransition('failed', 'fallback checkout failed')
      throw gitError(checkout, options.directory)
    }
    machine.assertTransition('ready', 'fallback checkout ready')
    return {
      worktreeAdded: true,
      cow: {
        enabled: false,
        trackedCloned: 0,
        hydratedDirs: [],
        skippedDirs: [],
        fallbackReason:
          error instanceof Error ? error.message : String(error),
      },
    }
  }

  machine.assertTransition('hydrating-artifacts', 'hydrate ignored build dirs')
  const { hydratedDirs, skippedDirs } = hydrateReproducibleDirs(
    options,
    dirtyPaths,
    regularFiles,
    cloneDir,
  )
  machine.assertTransition('ready', 'cow worktree ready')
  return {
    worktreeAdded: true,
    cow: {
      enabled: true,
      trackedCloned,
      hydratedDirs,
      skippedDirs,
    },
  }
}
