/**
 * @file Cached Git index snapshot (via fast direct binary `.git/index` DIRC
 *   v2/v3 parser with `git ls-files --stage` fallback), working-tree dirty-file
 *   set (`git diff-files --name-only`), and multi-core `git grep` helpers.
 */

import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'

import { getActiveRepoFileIndex, toPosix } from './shared.mts'
import type { GitIndexSnapshot, RepoFileIndex } from './shared.mts'

const GIT_GREP_THREADS = String(
  Math.max(1, Math.min(8, availableParallelism())),
)

export function parseGitIndexBinary(
  buf: Buffer,
  skipOids = false,
): GitIndexSnapshot | undefined {
  if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'DIRC') {
    return undefined
  }
  const version = buf.readUInt32BE(4)
  if (version !== 2 && version !== 3) {
    return undefined
  }
  const count = buf.readUInt32BE(8)
  let offset = 12
  const trackedFiles: string[] = []
  const trackedSet = new Set<string>()
  const blobOids = new Map<string, string>()
  const upstreamGitlinks: string[] = []
  for (let i = 0; i < count; i += 1) {
    if (offset + 62 > buf.length) {
      return undefined
    }
    const entryStart = offset
    const mode = buf.readUInt32BE(offset + 24)
    const oidOff = offset + 40
    const flags = buf.readUInt16BE(offset + 60)
    offset += 62
    if (version === 3 && (flags & 0x4000) !== 0) {
      if (offset + 2 > buf.length) {
        return undefined
      }
      offset += 2
    }
    const nul = buf.indexOf(0, offset)
    if (nul < 0) {
      return undefined
    }
    const rel = buf.toString('utf8', offset, nul)
    offset = nul + 1
    offset += (8 - ((offset - entryStart) & 7)) & 7
    if (rel && !trackedSet.has(rel)) {
      trackedFiles.push(rel)
      trackedSet.add(rel)
      if (!skipOids) {
        blobOids.set(rel, buf.toString('hex', oidOff, oidOff + 20))
      }
      if (
        mode === 0o160000 &&
        rel.charCodeAt(0) === 117 &&
        rel.startsWith('upstream/')
      ) {
        upstreamGitlinks.push(rel)
      }
    }
  }
  return {
    trackedFiles,
    trackedSet,
    blobOids,
    upstreamGitlinks: upstreamGitlinks.toSorted(),
  }
}

function tryReadGitIndexBinary(rootDir: string): GitIndexSnapshot | undefined {
  const gitPath = path.join(rootDir, '.git')
  if (!existsSync(gitPath)) {
    return undefined
  }
  try {
    if (!statSync(gitPath).isDirectory()) {
      return undefined
    }
    const indexPath = path.join(gitPath, 'index')
    if (!existsSync(indexPath)) {
      return undefined
    }
    return parseGitIndexBinary(readFileSync(indexPath))
  } catch {
    return undefined
  }
}

export function parseGitStageOutput(stdout: string): GitIndexSnapshot {
  const trackedFiles: string[] = []
  const trackedSet = new Set<string>()
  const blobOids = new Map<string, string>()
  const upstreamGitlinks: string[] = []
  for (const line of stdout.split('\n')) {
    const tabIndex = line.indexOf('\t')
    if (tabIndex < 0) {
      continue
    }
    const rel = toPosix(line.slice(tabIndex + 1).trim())
    if (!rel) {
      continue
    }
    const meta = line.slice(0, tabIndex).split(' ')
    const mode = meta[0] ?? ''
    const oid = meta[1] ?? ''
    if (!trackedSet.has(rel)) {
      trackedFiles.push(rel)
      trackedSet.add(rel)
      if (oid) {
        blobOids.set(rel, oid)
      }
      if (mode === '160000' && rel.startsWith('upstream/')) {
        upstreamGitlinks.push(rel)
      }
    }
  }
  return {
    trackedFiles,
    trackedSet,
    blobOids,
    upstreamGitlinks: upstreamGitlinks.toSorted(),
  }
}

function parseLineSet(stdout: string): ReadonlySet<string> {
  const matches = new Set<string>()
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (trimmed) {
      matches.add(toPosix(trimmed))
    }
  }
  return matches
}

function makeGrepCacheKey(
  needles: readonly string[],
  relRoots: readonly string[],
): string {
  return `${needles.join('\0')}\u0001${relRoots.join('\0')}`
}

export async function loadGitSnapshotAsync(
  rootDir: string,
  skipOids = false,
): Promise<GitIndexSnapshot | null> {
  const gitPath = path.join(rootDir, '.git')
  if (!existsSync(gitPath)) {
    return null
  }
  try {
    if (statSync(gitPath).isDirectory()) {
      const indexPath = path.join(gitPath, 'index')
      if (existsSync(indexPath)) {
        const binary = parseGitIndexBinary(await readFile(indexPath), skipOids)
        if (binary) {
          return binary
        }
      }
    }
  } catch {
    // Fall back to `git ls-files --stage` below.
  }
  return await new Promise(resolve => {
    execFile(
      'git',
      ['ls-files', '--stage'],
      { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        if (error || typeof stdout !== 'string') {
          resolve(null)
          return
        }
        resolve(parseGitStageOutput(stdout))
      },
    )
  })
}

function loadGitSnapshot(rootDir: string): GitIndexSnapshot | undefined {
  const index = getActiveRepoFileIndex(rootDir)
  if (index && index.gitSnapshot !== undefined) {
    return index.gitSnapshot ?? undefined
  }
  const binary = tryReadGitIndexBinary(rootDir)
  if (binary) {
    if (index) {
      index.gitSnapshot = binary
    }
    return binary
  }
  if (!existsSync(path.join(rootDir, '.git'))) {
    if (index) {
      index.gitSnapshot = null
    }
    return undefined
  }
  const res = spawnSync('git', ['ls-files', '--stage'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.status !== 0 || typeof res.stdout !== 'string') {
    if (index) {
      index.gitSnapshot = null
    }
    return undefined
  }
  const snapshot = parseGitStageOutput(res.stdout)
  if (index) {
    index.gitSnapshot = snapshot
  }
  return snapshot
}

export function getGitTrackedFiles(
  rootDir: string,
): readonly string[] | undefined {
  return loadGitSnapshot(rootDir)?.trackedFiles
}

export function getGitTrackedFileSet(
  rootDir: string,
): ReadonlySet<string> | undefined {
  return loadGitSnapshot(rootDir)?.trackedSet
}

export function getGitBlobOids(
  rootDir: string,
): ReadonlyMap<string, string> | undefined {
  return loadGitSnapshot(rootDir)?.blobOids
}

export function getGitUpstreamGitlinks(rootDir: string): readonly string[] {
  return loadGitSnapshot(rootDir)?.upstreamGitlinks ?? []
}

export function prefetchGitDirtyFilesAsync(
  rootDir: string,
  relRoots?: readonly string[],
): Promise<ReadonlySet<string> | null> {
  if (!existsSync(path.join(rootDir, '.git'))) {
    return Promise.resolve(null)
  }
  const args = ['diff-files', '--name-only']
  if (relRoots && relRoots.length > 0) {
    args.push('--', ...relRoots)
  }
  return new Promise(resolve => {
    execFile(
      'git',
      args,
      { cwd: rootDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error || typeof stdout !== 'string') {
          resolve(null)
          return
        }
        resolve(parseLineSet(stdout))
      },
    )
  })
}

export function getGitDirtyFiles(
  rootDir: string,
): ReadonlySet<string> | undefined {
  const index = getActiveRepoFileIndex(rootDir)
  if (index && index.dirtyFiles !== undefined) {
    return index.dirtyFiles ?? undefined
  }
  if (!existsSync(path.join(rootDir, '.git'))) {
    if (index) {
      index.dirtyFiles = null
    }
    return undefined
  }
  const res = spawnSync('git', ['diff-files', '--name-only'], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (res.status !== 0 || typeof res.stdout !== 'string') {
    if (index) {
      index.dirtyFiles = null
    }
    return undefined
  }
  const dirty = parseLineSet(res.stdout)
  if (index) {
    index.dirtyFiles = dirty
  }
  return dirty
}

export function prefetchGitGrepAsync(
  rootDir: string,
  needles: readonly string[],
  relRoots: readonly string[],
  cache: Map<string, ReadonlySet<string> | null>,
): Promise<void> {
  if (!existsSync(path.join(rootDir, '.git'))) {
    return Promise.resolve()
  }
  const key = makeGrepCacheKey(needles, relRoots)
  const existingRoots = relRoots.filter(rel =>
    existsSync(path.resolve(rootDir, rel)),
  )
  if (existingRoots.length === 0) {
    cache.set(key, new Set<string>())
    return Promise.resolve()
  }
  const args = ['grep', '--threads', GIT_GREP_THREADS, '-I', '-l', '-F']
  for (const needle of needles) {
    args.push('-e', needle)
  }
  args.push('--', ...existingRoots)
  return new Promise(resolve => {
    execFile(
      'git',
      args,
      { cwd: rootDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (!error) {
          cache.set(key, parseLineSet(stdout))
          resolve()
          return
        }
        const exitCode = (error as { code?: number | string }).code
        cache.set(key, exitCode === 1 ? new Set<string>() : null)
        resolve()
      },
    )
  })
}

export function gitGrepFixedFiles(
  rootDir: string,
  needles: readonly string[],
  relRoots: readonly string[],
): ReadonlySet<string> | undefined {
  const index: RepoFileIndex | undefined = getActiveRepoFileIndex(rootDir)
  const key = makeGrepCacheKey(needles, relRoots)
  if (index && index.grepCache.has(key)) {
    return index.grepCache.get(key) ?? undefined
  }
  const trackedSet = getGitTrackedFileSet(rootDir)
  if (!trackedSet) {
    return undefined
  }
  const existingRoots = relRoots.filter(rel =>
    existsSync(path.resolve(rootDir, rel)),
  )
  if (existingRoots.length === 0) {
    const empty = new Set<string>()
    index?.grepCache.set(key, empty)
    return empty
  }
  const args = ['grep', '--threads', GIT_GREP_THREADS, '-I', '-l', '-F']
  for (const needle of needles) {
    args.push('-e', needle)
  }
  args.push('--', ...existingRoots)
  const res = spawnSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (res.status !== 0 && res.status !== 1) {
    index?.grepCache.set(key, null)
    return undefined
  }
  const matches = parseLineSet(res.stdout ?? '')
  index?.grepCache.set(key, matches)
  return matches
}
