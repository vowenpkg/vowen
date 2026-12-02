/**
 * @file Direct `.git` filesystem resolution and per-dispatch memoization for
 *   hot-path hooks and worktree ownership checks. Eliminates sequential `git`
 *   subprocess spawns (`rev-parse`, `symbolic-ref`, `show-ref`, `--git-path`)
 *   while preserving exact git worktree, bare-repo, `core.worktree`, and
 *   `packed-refs` semantics.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

export interface GitCheckoutFsInfo {
  readonly root: string
  readonly gitDirectory: string
  readonly commonDirectory: string
  readonly branch: string | undefined
  readonly headSha: string | undefined
  readonly detached: boolean
}

export interface GitDispatchCache {
  readonly checkouts: Map<string, GitCheckoutFsInfo | undefined>
  readonly packedRefs: Map<string, string | undefined>
  readonly porcelain: Map<string, unknown>
  readonly worktreeCheckouts: Map<string, unknown>
}

let activeDispatchCache: GitDispatchCache | undefined

export function getActiveGitDispatchCache(): GitDispatchCache | undefined {
  return activeDispatchCache
}

export function invalidateGitDispatchCache(): void {
  if (!activeDispatchCache) {
    return
  }
  activeDispatchCache.checkouts.clear()
  activeDispatchCache.packedRefs.clear()
  activeDispatchCache.porcelain.clear()
  activeDispatchCache.worktreeCheckouts.clear()
}

export async function withGitDispatchCache<T>(
  fn: () => T | Promise<T>,
): Promise<T> {
  if (activeDispatchCache) {
    return await fn()
  }
  activeDispatchCache = {
    checkouts: new Map(),
    packedRefs: new Map(),
    porcelain: new Map(),
    worktreeCheckouts: new Map(),
  }
  try {
    return await fn()
  } finally {
    activeDispatchCache = undefined
  }
}

interface CoreConfigValues {
  bare: boolean
  worktree: string | undefined
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function readUtf8Optional(filePath: string): string | undefined {
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
}

function parseGitConfigValue(raw: string): string {
  const trimmedStart = raw.trimStart()
  let out = ''
  let pendingSpace = ''
  let inQuote = false
  for (let i = 0, { length } = trimmedStart; i < length; i += 1) {
    const ch = trimmedStart[i]!
    if (inQuote) {
      if (ch === '\\' && i + 1 < length) {
        i += 1
        const next = trimmedStart[i]!
        if (next === 'n') {
          out += '\n'
        } else if (next === 't') {
          out += '\t'
        } else {
          out += next
        }
        continue
      }
      if (ch === '"') {
        inQuote = false
        continue
      }
      out += ch
      continue
    }
    if (ch === '#' || ch === ';') {
      break
    }
    if (ch === '"') {
      out += pendingSpace
      pendingSpace = ''
      inQuote = true
      continue
    }
    if (ch === ' ' || ch === '\t') {
      pendingSpace += ch
      continue
    }
    out += pendingSpace + ch
    pendingSpace = ''
  }
  return out
}

function parseGitBool(value: string): boolean {
  const lower = value.toLowerCase()
  return lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
}

function parseCoreConfigText(
  text: string,
  target: CoreConfigValues,
): CoreConfigValues {
  let inCore = false
  const lines = text.split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) {
      continue
    }
    if (line.startsWith('[')) {
      inCore = /^\[\s*core\s*\]\s*(?:[#;].*)?$/iu.test(line)
      continue
    }
    if (!inCore) {
      continue
    }
    const eq = line.indexOf('=')
    if (eq === -1) {
      continue
    }
    const key = line.slice(0, eq).trim().toLowerCase()
    const value = parseGitConfigValue(line.slice(eq + 1))
    if (key === 'bare') {
      target.bare = parseGitBool(value)
    } else if (key === 'worktree') {
      target.worktree = value || undefined
    }
  }
  return target
}

function readCoreConfig(
  commonDirectory: string,
  gitDirectory: string,
): CoreConfigValues {
  const values: CoreConfigValues = { bare: false, worktree: undefined }
  // `core.bare` and `core.worktree` in the shared common `config` apply only
  // to the primary checkout. A linked worktree (`gitDirectory !== commonDirectory`)
  // has its own working tree (and optional per-worktree `config.worktree`),
  // even when linked from a bare repository or a primary repo with `core.worktree`.
  if (gitDirectory === commonDirectory) {
    const commonConfig = readUtf8Optional(path.join(commonDirectory, 'config'))
    if (commonConfig !== undefined) {
      parseCoreConfigText(commonConfig, values)
    }
  }
  const worktreeConfig = readUtf8Optional(
    path.join(gitDirectory, 'config.worktree'),
  )
  if (worktreeConfig !== undefined) {
    parseCoreConfigText(worktreeConfig, values)
  }
  return values
}

function isBareGitDirectory(dir: string): boolean {
  if (!isRegularFile(path.join(dir, 'HEAD'))) {
    return false
  }
  const configText = readUtf8Optional(path.join(dir, 'config'))
  if (configText === undefined) {
    return false
  }
  return parseCoreConfigText(configText, { bare: false, worktree: undefined })
    .bare
}

type GitEntryResult =
  | { readonly kind: 'found'; readonly gitDirectory: string; readonly commonDirectory: string }
  | { readonly kind: 'invalid' }
  | undefined

function resolveCommonDir(gitDirectory: string): string {
  const commonDirRaw = readUtf8Optional(path.join(gitDirectory, 'commondir'))
  return commonDirRaw?.trim()
    ? realpathSync(path.resolve(gitDirectory, commonDirRaw.trim()))
    : gitDirectory
}

function resolveGitEntryAt(dir: string): GitEntryResult {
  const dotGit = path.join(dir, '.git')
  let stat
  try {
    stat = statSync(dotGit)
  } catch {
    return undefined
  }
  if (stat.isDirectory()) {
    const canonical = realpathSync(dotGit)
    if (!isRegularFile(path.join(canonical, 'HEAD'))) {
      return undefined
    }
    return {
      kind: 'found',
      gitDirectory: canonical,
      commonDirectory: canonical,
    }
  }
  if (!stat.isFile()) {
    return undefined
  }
  const content = readUtf8Optional(dotGit)
  const match = content ? /^gitdir:\s*(.+)$/mu.exec(content) : null
  const rawGitDir = match?.[1]?.trim()
  if (!rawGitDir) {
    return { kind: 'invalid' }
  }
  const gitDirectory = realpathSync(path.resolve(dir, rawGitDir))
  if (!isRegularFile(path.join(gitDirectory, 'HEAD'))) {
    return { kind: 'invalid' }
  }
  return {
    kind: 'found',
    gitDirectory,
    commonDirectory: resolveCommonDir(gitDirectory),
  }
}

function parseHeadState(gitDirectory: string): {
  branch: string | undefined
  headSha: string | undefined
  detached: boolean
} {
  const headText = readUtf8Optional(path.join(gitDirectory, 'HEAD'))?.trim()
  if (!headText) {
    return { branch: undefined, headSha: undefined, detached: false }
  }
  if (headText.startsWith('ref:')) {
    const refTarget = headText.slice('ref:'.length).trim()
    const branch = refTarget.startsWith('refs/heads/')
      ? refTarget.slice('refs/heads/'.length)
      : undefined
    return { branch, headSha: undefined, detached: false }
  }
  return { branch: undefined, headSha: headText, detached: true }
}

function resolveFromEnvGitDir(
  canonicalStart: string,
  envGitDir: string,
): GitCheckoutFsInfo | undefined {
  let gitDirectory: string
  let commonDirectory: string
  try {
    gitDirectory = realpathSync(path.resolve(canonicalStart, envGitDir))
    if (!isRegularFile(path.join(gitDirectory, 'HEAD'))) {
      return undefined
    }
    commonDirectory = resolveCommonDir(gitDirectory)
  } catch {
    return undefined
  }
  const core = readCoreConfig(commonDirectory, gitDirectory)
  const envWorkTree = process.env['GIT_WORK_TREE']?.trim()
  let root: string
  if (envWorkTree) {
    try {
      root = realpathSync(path.resolve(canonicalStart, envWorkTree))
    } catch {
      return undefined
    }
  } else if (core.worktree) {
    try {
      root = realpathSync(path.resolve(gitDirectory, core.worktree))
    } catch {
      return undefined
    }
  } else if (core.bare) {
    return undefined
  } else {
    root = canonicalStart
  }
  const head = parseHeadState(gitDirectory)
  return {
    root,
    gitDirectory,
    commonDirectory,
    branch: head.branch,
    headSha: head.headSha,
    detached: head.detached,
  }
}

function resolveCheckoutUncached(
  startDir: string,
): GitCheckoutFsInfo | undefined {
  let canonicalStart: string
  try {
    canonicalStart = realpathSync(path.resolve(startDir))
  } catch {
    return undefined
  }
  const envGitDir = process.env['GIT_DIR']?.trim()
  if (envGitDir) {
    return resolveFromEnvGitDir(canonicalStart, envGitDir)
  }
  let current = canonicalStart
  while (true) {
    let entry: GitEntryResult
    try {
      entry = resolveGitEntryAt(current)
    } catch {
      return undefined
    }
    if (entry?.kind === 'invalid') {
      return undefined
    }
    if (entry?.kind === 'found') {
      if (
        canonicalStart === entry.gitDirectory ||
        canonicalStart.startsWith(`${entry.gitDirectory}${path.sep}`)
      ) {
        return undefined
      }
      const core = readCoreConfig(entry.commonDirectory, entry.gitDirectory)
      if (core.bare) {
        return undefined
      }
      let root = current
      if (core.worktree) {
        try {
          root = realpathSync(path.resolve(entry.gitDirectory, core.worktree))
        } catch {
          return undefined
        }
      }
      const head = parseHeadState(entry.gitDirectory)
      return {
        root,
        gitDirectory: entry.gitDirectory,
        commonDirectory: entry.commonDirectory,
        branch: head.branch,
        headSha: head.headSha,
        detached: head.detached,
      }
    }
    if (isBareGitDirectory(current)) {
      return undefined
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return undefined
    }
    current = parent
  }
}

export function resolveGitCheckoutFs(
  startDir: string,
): GitCheckoutFsInfo | undefined {
  const hasEnvOverride = Boolean(
    process.env['GIT_DIR']?.trim() || process.env['GIT_WORK_TREE']?.trim(),
  )
  const cache = hasEnvOverride ? undefined : activeDispatchCache
  const key = cache ? path.resolve(startDir) : ''
  if (cache && cache.checkouts.has(key)) {
    return cache.checkouts.get(key)
  }
  const result = resolveCheckoutUncached(startDir)
  if (cache) {
    cache.checkouts.set(key, result)
  }
  return result
}

function readPackedRefs(commonDirectory: string): string | undefined {
  const cache = activeDispatchCache
  if (cache && cache.packedRefs.has(commonDirectory)) {
    return cache.packedRefs.get(commonDirectory)
  }
  const content = readUtf8Optional(path.join(commonDirectory, 'packed-refs'))
  if (cache) {
    cache.packedRefs.set(commonDirectory, content)
  }
  return content
}

export function refExistsInGitCommonDir(
  commonDirectory: string,
  refName: string,
): boolean {
  if (isRegularFile(path.join(commonDirectory, refName))) {
    return true
  }
  const packed = readPackedRefs(commonDirectory)
  if (!packed) {
    return false
  }
  const lines = packed.split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line || line.startsWith('#') || line.startsWith('^')) {
      continue
    }
    const space = line.indexOf(' ')
    if (space !== -1 && line.slice(space + 1) === refName) {
      return true
    }
  }
  return false
}

export function readOriginHeadBranch(
  commonDirectory: string,
): string | undefined {
  const content = readUtf8Optional(
    path.join(commonDirectory, 'refs', 'remotes', 'origin', 'HEAD'),
  )?.trim()
  if (!content || !content.startsWith('ref:')) {
    return undefined
  }
  const refTarget = content.slice('ref:'.length).trim()
  const prefix = 'refs/remotes/origin/'
  return refTarget.startsWith(prefix) ? refTarget.slice(prefix.length) : undefined
}

export function readLocalDefaultBranchFs(
  commonDirectory: string,
): string | undefined {
  const originHead = readOriginHeadBranch(commonDirectory)
  if (originHead) {
    return originHead
  }
  if (refExistsInGitCommonDir(commonDirectory, 'refs/heads/main')) {
    return 'main'
  }
  if (refExistsInGitCommonDir(commonDirectory, 'refs/heads/master')) {
    return 'master'
  }
  return undefined
}

export function readRemoteDefaultBranchFs(commonDirectory: string): string {
  const originHead = readOriginHeadBranch(commonDirectory)
  if (originHead) {
    return originHead
  }
  if (refExistsInGitCommonDir(commonDirectory, 'refs/remotes/origin/main')) {
    return 'main'
  }
  if (refExistsInGitCommonDir(commonDirectory, 'refs/remotes/origin/master')) {
    return 'master'
  }
  return 'main'
}

export const SEQUENCER_MARKERS: readonly string[] = [
  'rebase-merge',
  'rebase-apply',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
]

export function hasSequencerMarkerFs(
  gitDirectory: string,
  markers: readonly string[] = SEQUENCER_MARKERS,
): boolean {
  for (let i = 0, { length } = markers; i < length; i += 1) {
    if (existsSync(path.join(gitDirectory, markers[i]!))) {
      return true
    }
  }
  return false
}
