// max-file-lines: shared-utilities: cohesive path, CLI-flag, repo-index, and cached-text helpers.
/**
 * @file Shared path, CLI-flag, single-pass sync/async repo file index, cached
 *   text helpers, and directory-walk utilities for code-is-law scripts.
 */

import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import type {
  CleanBlobCacheState,
  ScriptCatalogCacheState,
  SkillsCacheState,
} from './blob-cache.mts'
import { loadGitSnapshotAsync } from './git-index.mts'

export {
  getGitBlobOids,
  getGitDirtyFiles,
  getGitTrackedFileSet,
  getGitTrackedFiles,
  getGitUpstreamGitlinks,
  gitGrepFixedFiles,
  loadGitSnapshotAsync,
  parseGitIndexBinary,
  parseGitStageOutput,
  prefetchGitDirtyFilesAsync,
  prefetchGitGrepAsync,
} from './git-index.mts'

export const DEFAULT_SKIP_DIRS = new Set([
  '.cache',
  '.git',
  '.repo-map',
  '.venv',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'target',
  'upstream',
])

export const DEFAULT_SKIP_REL_DIRS = new Set(['docs/audit'])

export interface RepoFileEntry {
  rel: string
  base: string
  dir: string
}

export interface GitIndexSnapshot {
  trackedFiles: readonly string[]
  trackedSet: ReadonlySet<string>
  blobOids: ReadonlyMap<string, string>
  upstreamGitlinks: readonly string[]
}

export interface RepoFileIndex {
  rootDir: string
  files: readonly RepoFileEntry[]
  fileSet: ReadonlySet<string>
  symlinks: readonly string[]
  byBase: ReadonlyMap<string, readonly string[]>
  byTopDir: ReadonlyMap<string, readonly RepoFileEntry[]>
  bySubDir: ReadonlyMap<string, readonly RepoFileEntry[]>
  byExt?: ReadonlyMap<string, readonly string[]>
  dirChildren: ReadonlyMap<string, readonly RepoFileEntry[]>
  textCache: Map<string, string>
  jsonCache: Map<string, unknown>
  grepCache: Map<string, ReadonlySet<string> | null>
  gitSnapshot?: GitIndexSnapshot | null
  dirtyFiles?: ReadonlySet<string> | null
  cleanBlobs?: CleanBlobCacheState
  skillsCache?: SkillsCacheState
  scriptCatalogCache?: ScriptCatalogCacheState
}

const activeRepoIndexes = new Map<string, RepoFileIndex>()

export function toPosix(filePath: string): string {
  return filePath.replaceAll(path.sep, '/')
}

export function isGeneratedFilename(filePath: string): boolean {
  const base = path.posix.basename(toPosix(filePath))
  return (
    /\.generated\.[^/]+$/u.test(base) &&
    !/\.test\.[^/]+$/u.test(base) &&
    !/\.d\.mts$/u.test(base)
  )
}

export function readFlagValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const index = args.indexOf(flag)
  if (index !== -1 && args[index + 1]) {
    return args[index + 1]
  }
  const prefix = `${flag}=`
  const inline = args.find(arg => arg.startsWith(prefix))
  return inline ? inline.slice(prefix.length) : undefined
}

interface WalkCtx {
  files: RepoFileEntry[]
  fileSet: Set<string>
  symlinks: string[]
  byBase: Map<string, string[]>
  byTopDir: Map<string, RepoFileEntry[]>
  bySubDir: Map<string, RepoFileEntry[]>
  dirChildren: Map<string, RepoFileEntry[]>
}

function createWalkCtx(): WalkCtx {
  return {
    files: [],
    fileSet: new Set(),
    symlinks: [],
    byBase: new Map(),
    byTopDir: new Map(),
    bySubDir: new Map(),
    dirChildren: new Map(),
  }
}

function ensureBucket(
  map: Map<string, RepoFileEntry[]>,
  key: string,
): RepoFileEntry[] {
  let bucket = map.get(key)
  if (!bucket) {
    bucket = []
    map.set(key, bucket)
  }
  return bucket
}

function recordIndexedFile(
  ctx: WalkCtx,
  rel: string,
  base: string,
  relDir: string,
  topBucket: RepoFileEntry[] | undefined,
  subBucket: RepoFileEntry[] | undefined,
  children: RepoFileEntry[],
): void {
  const item: RepoFileEntry = { rel, base, dir: relDir }
  ctx.files.push(item)
  ctx.fileSet.add(rel)
  children.push(item)
  topBucket?.push(item)
  subBucket?.push(item)
  const list = ctx.byBase.get(base)
  if (list) list.push(rel)
  else ctx.byBase.set(base, [rel])
}

function walkIndex(
  ctx: WalkCtx,
  currentDir: string,
  relDir: string,
  topBucket: RepoFileEntry[] | undefined,
  subBucket: RepoFileEntry[] | undefined,
): void {
  const children: RepoFileEntry[] = []
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const name = entry.name
    if (DEFAULT_SKIP_DIRS.has(name)) continue
    const rel = relDir ? `${relDir}/${name}` : name
    if (entry.isSymbolicLink()) {
      ctx.symlinks.push(rel)
    } else if (entry.isDirectory()) {
      if (DEFAULT_SKIP_REL_DIRS.has(rel)) continue
      const nextTop = topBucket ?? ensureBucket(ctx.byTopDir, name)
      const nextSub =
        subBucket ?? (topBucket ? ensureBucket(ctx.bySubDir, rel) : undefined)
      walkIndex(ctx, currentDir + path.sep + name, rel, nextTop, nextSub)
    } else if (entry.isFile()) {
      recordIndexedFile(ctx, rel, name, relDir, topBucket, subBucket, children)
    }
  }
  if (children.length > 0) ctx.dirChildren.set(relDir, children)
}

async function walkIndexAsync(
  ctx: WalkCtx,
  currentDir: string,
  relDir: string,
  topBucket: RepoFileEntry[] | undefined,
  subBucket: RepoFileEntry[] | undefined,
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  const children: RepoFileEntry[] = []
  const subdirs: Array<Promise<void>> = []
  for (const entry of entries) {
    const name = entry.name
    if (DEFAULT_SKIP_DIRS.has(name)) continue
    const rel = relDir ? `${relDir}/${name}` : name
    if (entry.isSymbolicLink()) {
      ctx.symlinks.push(rel)
    } else if (entry.isDirectory()) {
      if (DEFAULT_SKIP_REL_DIRS.has(rel)) continue
      const nextTop = topBucket ?? ensureBucket(ctx.byTopDir, name)
      const nextSub =
        subBucket ?? (topBucket ? ensureBucket(ctx.bySubDir, rel) : undefined)
      subdirs.push(
        walkIndexAsync(
          ctx,
          currentDir + path.sep + name,
          rel,
          nextTop,
          nextSub,
        ),
      )
    } else if (entry.isFile()) {
      recordIndexedFile(ctx, rel, name, relDir, topBucket, subBucket, children)
    }
  }
  if (children.length > 0) ctx.dirChildren.set(relDir, children)
  if (subdirs.length > 0) await Promise.all(subdirs)
}

function finalizeIndex(
  resolved: string,
  ctx: WalkCtx,
  gitSnapshot?: GitIndexSnapshot | null,
): RepoFileIndex {
  return {
    rootDir: resolved,
    files: ctx.files,
    fileSet: ctx.fileSet,
    symlinks: ctx.symlinks.toSorted(),
    byBase: ctx.byBase,
    byTopDir: ctx.byTopDir,
    bySubDir: ctx.bySubDir,
    dirChildren: ctx.dirChildren,
    textCache: new Map<string, string>(),
    jsonCache: new Map<string, unknown>(),
    grepCache: new Map<string, ReadonlySet<string> | null>(),
    ...(gitSnapshot !== undefined ? { gitSnapshot } : {}),
  }
}

export function getIndexByExt(
  index: RepoFileIndex,
): ReadonlyMap<string, readonly string[]> {
  if (index.byExt) {
    return index.byExt
  }
  const byExt = new Map<string, string[]>()
  for (const [base, paths] of index.byBase) {
    const dot = base.lastIndexOf('.')
    if (dot > 0) {
      const ext = base.slice(dot)
      const list = byExt.get(ext)
      if (list) {
        list.push(...paths)
      } else {
        byExt.set(ext, [...paths])
      }
    }
  }
  index.byExt = byExt
  return byExt
}

export function buildRepoFileIndex(rootDir: string): RepoFileIndex {
  const resolved = path.resolve(rootDir)
  const ctx = createWalkCtx()
  if (existsSync(resolved)) {
    walkIndex(ctx, resolved, '', undefined, undefined)
  }
  return finalizeIndex(resolved, ctx)
}

async function execGitZAsync(
  rootDir: string,
  args: readonly string[],
): Promise<string | null> {
  return await new Promise(resolve => {
    execFile(
      'git',
      args,
      { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        resolve(error || typeof stdout !== 'string' ? null : stdout)
      },
    )
  })
}

function isSkippedIndexPath(rel: string): boolean {
  for (const skipRel of DEFAULT_SKIP_REL_DIRS) {
    if (rel === skipRel || rel.startsWith(`${skipRel}/`)) {
      return true
    }
  }
  const parts = rel.split('/')
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (DEFAULT_SKIP_DIRS.has(parts[i]!)) {
      return true
    }
  }
  return false
}

function populateCtxFromPaths(ctx: WalkCtx, relPaths: Iterable<string>): void {
  for (const rel of relPaths) {
    if (isSkippedIndexPath(rel)) {
      continue
    }
    const slash = rel.lastIndexOf('/')
    const relDir = slash === -1 ? '' : rel.slice(0, slash)
    const base = slash === -1 ? rel : rel.slice(slash + 1)
    let children = ctx.dirChildren.get(relDir)
    if (!children) {
      children = []
      ctx.dirChildren.set(relDir, children)
    }
    let topBucket: RepoFileEntry[] | undefined
    let subBucket: RepoFileEntry[] | undefined
    if (relDir !== '') {
      const firstSlash = relDir.indexOf('/')
      const topDir = firstSlash === -1 ? relDir : relDir.slice(0, firstSlash)
      topBucket = ensureBucket(ctx.byTopDir, topDir)
      if (firstSlash !== -1) {
        const secondSlash = relDir.indexOf('/', firstSlash + 1)
        const subDir =
          secondSlash === -1 ? relDir : relDir.slice(0, secondSlash)
        subBucket = ensureBucket(ctx.bySubDir, subDir)
      }
    }
    recordIndexedFile(ctx, rel, base, relDir, topBucket, subBucket, children)
  }
}

export async function buildRepoFileIndexAsync(
  rootDir: string,
  skipOids = false,
): Promise<RepoFileIndex> {
  const resolved = path.resolve(rootDir)
  const ctx = createWalkCtx()
  const hasGit = existsSync(path.join(resolved, '.git'))
  const gitPromise = loadGitSnapshotAsync(resolved, skipOids)
  const statusPromise = hasGit
    ? execGitZAsync(resolved, ['status', '--porcelain=v1', '-uno', '-z'])
    : Promise.resolve(null)
  const othersPromise = hasGit
    ? execGitZAsync(resolved, [
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
      ])
    : Promise.resolve(null)

  const [gitSnapshot, statusOut, othersOut] = await Promise.all([
    gitPromise,
    statusPromise,
    othersPromise,
  ])

  if (
    gitSnapshot &&
    gitSnapshot.trackedFiles.length > 0 &&
    statusOut !== null &&
    othersOut !== null
  ) {
    const deleted = new Set<string>()
    const tokens = statusOut.split('\0')
    for (let i = 0, { length } = tokens; i < length; i += 1) {
      const token = tokens[i]!
      if (token.length < 4) {
        continue
      }
      const x = token[0]!
      const y = token[1]!
      const filePath = token.slice(3)
      if (x === 'D' || y === 'D') {
        deleted.add(filePath)
      }
      if (x === 'R' || x === 'C') {
        const oldPath = tokens[i + 1]
        if (x === 'R' && oldPath) {
          deleted.add(oldPath)
        }
        i += 1
      }
    }

    const allPaths: string[] = []
    for (const rel of gitSnapshot.trackedFiles) {
      if (!deleted.has(rel)) {
        allPaths.push(rel)
      }
    }
    for (const rel of othersOut.split('\0')) {
      if (
        rel &&
        !rel.startsWith('.git/') &&
        !rel.includes('/.git/') &&
        !rel.startsWith('node_modules/') &&
        !rel.includes('/node_modules/')
      ) {
        allPaths.push(rel)
      }
    }
    populateCtxFromPaths(ctx, allPaths)
    return finalizeIndex(resolved, ctx, gitSnapshot)
  }

  if (existsSync(resolved)) {
    await walkIndexAsync(ctx, resolved, '', undefined, undefined)
  }
  return finalizeIndex(resolved, ctx, gitSnapshot)
}

export async function prewarmTextCacheAsync(
  index: RepoFileIndex,
  relFiles: readonly string[],
  concurrency = 24,
): Promise<void> {
  const pending = relFiles.filter(rel => !index.textCache.has(rel))
  if (pending.length === 0) {
    return
  }
  let cursor = 0
  const workers = Array.from(
    { length: Math.min(concurrency, pending.length) },
    async () => {
      while (cursor < pending.length) {
        const rel = pending[cursor]!
        cursor += 1
        try {
          const text = await readFile(path.resolve(index.rootDir, rel), 'utf8')
          index.textCache.set(rel, text)
        } catch {
          // Skip unreadable or vanished files; checkers handle errors explicitly.
        }
      }
    },
  )
  await Promise.all(workers)
}

export function getActiveRepoFileIndex(
  rootDir: string,
): RepoFileIndex | undefined {
  return activeRepoIndexes.get(path.resolve(rootDir))
}

export function withRepoFileIndex<T>(
  rootDir: string,
  fn: (index: RepoFileIndex) => T,
): T {
  const resolved = path.resolve(rootDir)
  const existing = activeRepoIndexes.get(resolved)
  if (existing) {
    return fn(existing)
  }
  const created = buildRepoFileIndex(resolved)
  activeRepoIndexes.set(resolved, created)
  try {
    return fn(created)
  } finally {
    activeRepoIndexes.delete(resolved)
  }
}

export async function withRepoFileIndexAsync<T>(
  rootDir: string,
  fn: (index: RepoFileIndex) => T | Promise<T>,
  prebuiltIndex?: Promise<RepoFileIndex>,
): Promise<T> {
  const resolved = path.resolve(rootDir)
  const existing = activeRepoIndexes.get(resolved)
  if (existing) {
    return await fn(existing)
  }
  const created = await (prebuiltIndex ?? buildRepoFileIndexAsync(resolved))
  activeRepoIndexes.set(resolved, created)
  try {
    return await fn(created)
  } finally {
    activeRepoIndexes.delete(resolved)
  }
}

export function hasRepoFile(rootDir: string, relPath: string): boolean {
  const index = getActiveRepoFileIndex(rootDir)
  return index
    ? index.fileSet.has(relPath)
    : existsSync(path.resolve(rootDir, relPath))
}

export function readRepoDirFiles(
  rootDir: string,
  relDir: string,
): readonly string[] | undefined {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const entries = index.dirChildren.get(relDir)
    return entries ? entries.map(item => item.base) : undefined
  }
  const absDir = path.resolve(rootDir, relDir)
  if (!existsSync(absDir)) return undefined
  return readdirSync(absDir, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
}

export function readTextCached(rootDir: string, relFile: string): string {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const cached = index.textCache.get(relFile)
    if (cached !== undefined) {
      return cached
    }
    const text = readFileSync(path.resolve(rootDir, relFile), 'utf8')
    index.textCache.set(relFile, text)
    return text
  }
  return readFileSync(path.resolve(rootDir, relFile), 'utf8')
}

function normalizeRelDir(
  rootDir: string,
  startDir: string,
): string | undefined {
  const rel = toPosix(
    path.relative(path.resolve(rootDir), path.resolve(startDir)),
  )
  if (rel === '' || rel === '.') {
    return ''
  }
  if (rel.startsWith('..')) {
    return undefined
  }
  return rel
}

function collectFromIndex(
  index: RepoFileIndex,
  relStart: string,
  predicate: (fileName: string) => boolean,
  out: string[],
  recursive: boolean,
): void {
  if (!recursive) {
    for (const item of index.dirChildren.get(relStart) ?? []) {
      if (predicate(item.base)) {
        out.push(item.rel)
      }
    }
    return
  }
  if (!relStart) {
    for (const [base, paths] of index.byBase) {
      if (predicate(base)) {
        out.push(...paths)
      }
    }
    return
  }
  const slashIdx = relStart.indexOf('/')
  if (slashIdx === -1) {
    for (const item of index.byTopDir.get(relStart) ?? []) {
      if (predicate(item.base)) {
        out.push(item.rel)
      }
    }
    return
  }
  const secondSlash = relStart.indexOf('/', slashIdx + 1)
  if (secondSlash === -1) {
    for (const item of index.bySubDir.get(relStart) ?? []) {
      if (predicate(item.base)) {
        out.push(item.rel)
      }
    }
    return
  }
  const bucket = index.bySubDir.get(relStart.slice(0, secondSlash))
  if (!bucket) {
    return
  }
  const prefix = `${relStart}/`
  for (const item of bucket) {
    if (item.rel.startsWith(prefix) && predicate(item.base)) {
      out.push(item.rel)
    }
  }
}

export function collectFiles(
  rootDir: string,
  startDir: string,
  predicate: (fileName: string) => boolean,
  out: string[],
  recursive = true,
  skipDirs: ReadonlySet<string> = DEFAULT_SKIP_DIRS,
): void {
  if (skipDirs === DEFAULT_SKIP_DIRS) {
    const index = getActiveRepoFileIndex(rootDir)
    if (index) {
      const relStart = normalizeRelDir(rootDir, startDir)
      if (relStart !== undefined) {
        collectFromIndex(index, relStart, predicate, out, recursive)
        return
      }
    }
  }
  if (!existsSync(startDir)) {
    return
  }
  for (const entry of readdirSync(startDir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) {
      continue
    }
    const fullPath = path.join(startDir, entry.name)
    const rel = toPosix(path.relative(rootDir, fullPath))
    if (entry.isDirectory()) {
      if (recursive && !DEFAULT_SKIP_REL_DIRS.has(rel)) {
        collectFiles(rootDir, fullPath, predicate, out, true, skipDirs)
      }
    } else if (entry.isFile() && predicate(entry.name)) {
      out.push(rel)
    }
  }
}
