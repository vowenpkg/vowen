/**
 * @file Zero-spawn `.git/index` repo snapshot and cryptographic working-tree
 *   fingerprinter for the check engine. Reads `.git/index` binary DIRC v2/v3
 *   entries once (~8ms) and hashes dirty working-tree entries from the
 *   pre-captured porcelain snapshot, giving every worker thread the full
 *   tracked file list and per-file content OIDs without spawning git.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

export const REPO_SNAPSHOT_KEY = Symbol.for('vowen.check.repoSnapshot')

export type RepoDomainScope =
  | 'code'
  | 'docs'
  | 'hooks'
  | 'json'
  | 'native'
  | 'nonTestCode'
  | 'skills'
  | 'tests'
  | 'workflows'
  | 'yaml'

export interface RepoSnapshot {
  readonly root: string
  readonly trackedFiles: readonly string[]
  readonly blobOids: Readonly<Record<string, string>>
  readonly dirtyOids: Readonly<Record<string, string>>
  readonly baseFingerprint: string
  readonly treeFingerprint: string
  readonly scopeDigestCache: Map<string, string>
}

interface ParsedIndex {
  readonly trackedFiles: string[]
  readonly blobOids: Record<string, string>
}

export function parseGitIndexDirc(buf: Buffer): ParsedIndex | undefined {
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
  const blobOids: Record<string, string> = Object.create(null)
  let prev = ''
  for (let i = 0; i < count; i += 1) {
    if (offset + 62 > buf.length) {
      return undefined
    }
    const entryStart = offset
    const oidOff = offset + 40
    const flags = buf.readUInt16BE(offset + 60)
    offset += 62
    if (version === 3 && (flags & 0x40_00) !== 0) {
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
    if (rel && rel !== prev) {
      trackedFiles.push(rel)
      blobOids[rel] = buf.toString('hex', oidOff, oidOff + 20)
      prev = rel
    }
  }
  return { trackedFiles, blobOids }
}

function hashFileContent(absPath: string): string {
  try {
    const content = readFileSync(absPath)
    return createHash('sha1').update(content).digest('hex')
  } catch {
    return 'DELETED'
  }
}

function parsePorcelainPaths(porcelain: string): string[] {
  const paths: string[] = []
  for (const rawLine of porcelain.split(/\r?\n/)) {
    if (rawLine.length < 4) {
      continue
    }
    const body = rawLine.slice(3)
    const arrow = body.indexOf(' -> ')
    const rel = arrow >= 0 ? body.slice(arrow + 4) : body
    const unquoted =
      rel.startsWith('"') && rel.endsWith('"') ? rel.slice(1, -1) : rel
    if (unquoted) {
      paths.push(normalizePath(unquoted))
    }
  }
  return paths
}

function readHeadIdentity(gitDir: string): string {
  try {
    const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) {
      return head
    }
    const refPath = path.join(gitDir, head.slice(5).trim())
    if (existsSync(refPath)) {
      return `${head}:${readFileSync(refPath, 'utf8').trim()}`
    }
    return head
  } catch {
    return ''
  }
}

function computeTreeFingerprint(
  baseFingerprint: string,
  dirtyOids: Readonly<Record<string, string>>,
): string {
  const hasher = createHash('sha256')
  hasher.update(baseFingerprint)
  hasher.update('\0')
  const dirtyPaths = Object.keys(dirtyOids).toSorted()
  for (let i = 0, { length } = dirtyPaths; i < length; i += 1) {
    const rel = dirtyPaths[i]!
    hasher.update(rel)
    hasher.update('=')
    hasher.update(dirtyOids[rel]!)
    hasher.update('\n')
  }
  return hasher.digest('hex')
}

export function patchRepoSnapshot(
  prev: RepoSnapshot,
  changedRelPaths: readonly string[],
): RepoSnapshot | undefined {
  if (changedRelPaths.length === 0) {
    return prev
  }
  const nextDirty: Record<string, string> = Object.assign(
    Object.create(null) as Record<string, string>,
    prev.dirtyOids,
  )
  for (let i = 0, { length } = changedRelPaths; i < length; i += 1) {
    const rel = normalizePath(changedRelPaths[i]!)
    if (!Object.hasOwn(prev.blobOids, rel)) {
      return undefined
    }
    nextDirty[rel] = hashFileContent(path.join(prev.root, rel))
  }
  return {
    root: prev.root,
    trackedFiles: prev.trackedFiles,
    blobOids: prev.blobOids,
    dirtyOids: nextDirty,
    baseFingerprint: prev.baseFingerprint,
    treeFingerprint: computeTreeFingerprint(prev.baseFingerprint, nextDirty),
    scopeDigestCache: new Map<string, string>(),
  }
}

export function captureRepoSnapshot(
  repoRoot: string,
  porcelain?: string | undefined,
): RepoSnapshot | undefined {
  const root = path.resolve(repoRoot)
  const gitDir = path.join(root, '.git')
  if (!existsSync(gitDir)) {
    return undefined
  }
  let indexBuf: Buffer
  try {
    if (!statSync(gitDir).isDirectory()) {
      return undefined
    }
    const indexPath = path.join(gitDir, 'index')
    if (!existsSync(indexPath)) {
      return undefined
    }
    indexBuf = readFileSync(indexPath)
  } catch {
    return undefined
  }
  const parsed = parseGitIndexDirc(indexBuf)
  if (!parsed) {
    return undefined
  }
  const dirtyOids: Record<string, string> = Object.create(null)
  const dirtyPaths = porcelain ? parsePorcelainPaths(porcelain).toSorted() : []
  const baseHasher = createHash('sha256')
  baseHasher.update(readHeadIdentity(gitDir))
  baseHasher.update('\0')
  baseHasher.update(indexBuf.subarray(Math.max(0, indexBuf.length - 20)))
  const baseFingerprint = baseHasher.digest('hex')
  for (let i = 0, { length } = dirtyPaths; i < length; i += 1) {
    const rel = dirtyPaths[i]!
    dirtyOids[rel] = hashFileContent(path.join(root, rel))
  }
  return {
    root,
    trackedFiles: parsed.trackedFiles,
    blobOids: parsed.blobOids,
    dirtyOids,
    baseFingerprint,
    treeFingerprint: computeTreeFingerprint(baseFingerprint, dirtyOids),
    scopeDigestCache: new Map<string, string>(),
  }
}

// Matches JS/TS source extensions.
const CODE_FILE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/
// Matches test or spec filename infixes.
const TEST_FILE_INFIX_RE = /\.(?:test|spec)\./
// Matches native Rust/Go/C/C++ source extensions.
const NATIVE_FILE_EXT_RE = /\.(?:rs|go|c|cc|cpp|cxx|h|hh|hpp)$/

const DOMAIN_SCOPE_MATCHERS: Readonly<
  Record<string, (rel: string) => boolean>
> = {
  code: rel => CODE_FILE_EXT_RE.test(rel),
  nonTestCode: rel =>
    CODE_FILE_EXT_RE.test(rel) &&
    !rel.startsWith('test/') &&
    !rel.includes('/test/') &&
    !TEST_FILE_INFIX_RE.test(rel),
  tests: rel =>
    CODE_FILE_EXT_RE.test(rel) &&
    (rel.startsWith('test/') ||
      rel.includes('/test/') ||
      TEST_FILE_INFIX_RE.test(rel)),
  docs: rel => rel.endsWith('.md') || rel.endsWith('.mdx'),
  json: rel => rel.endsWith('.json') || rel.endsWith('.jsonc'),
  yaml: rel => rel.endsWith('.yml') || rel.endsWith('.yaml'),
  native: rel =>
    NATIVE_FILE_EXT_RE.test(rel) ||
    rel.endsWith('Cargo.toml') ||
    rel.endsWith('Cargo.lock'),
  workflows: rel => rel.startsWith('.github/') || rel.includes('/.github/'),
  hooks: rel =>
    rel.startsWith('packages/ai/catalog/hooks/') ||
    rel.startsWith('.claude/hooks/'),
  skills: rel =>
    rel.startsWith('packages/ai/catalog/skills/') ||
    rel.startsWith('.claude/skills/'),
}

function matchesDomainScope(rel: string, scope: string): boolean {
  const matcher = DOMAIN_SCOPE_MATCHERS[scope]
  return matcher ? matcher(rel) : false
}

export function getScopeDigest(
  snapshot: RepoSnapshot,
  scope: string,
): string | undefined {
  const cached = snapshot.scopeDigestCache.get(scope)
  if (cached !== undefined) {
    return cached
  }
  const hasher = createHash('sha256')
  hasher.update(scope)
  hasher.update('\0')
  const { trackedFiles } = snapshot
  for (let i = 0, { length } = trackedFiles; i < length; i += 1) {
    const rel = trackedFiles[i]!
    if (!matchesDomainScope(rel, scope)) {
      continue
    }
    const oid = effectiveFileOid(snapshot, rel) ?? ''
    hasher.update(rel)
    hasher.update('=')
    hasher.update(oid)
    hasher.update('\n')
  }
  // Include dirty untracked files belonging to this scope so newly created
  // untracked files also invalidate the scope digest cleanly.
  const dirtyKeys = Object.keys(snapshot.dirtyOids).toSorted()
  for (let i = 0, { length } = dirtyKeys; i < length; i += 1) {
    const rel = dirtyKeys[i]!
    if (Object.hasOwn(snapshot.blobOids, rel)) {
      continue
    }
    if (!matchesDomainScope(rel, scope)) {
      continue
    }
    hasher.update(rel)
    hasher.update('=')
    hasher.update(snapshot.dirtyOids[rel]!)
    hasher.update('\n')
  }
  const digest = hasher.digest('hex').slice(0, 24)
  snapshot.scopeDigestCache.set(scope, digest)
  return digest
}

export function effectiveFileOid(
  snapshot: RepoSnapshot,
  relPath: string,
): string | undefined {
  const norm = normalizePath(relPath)
  if (Object.hasOwn(snapshot.dirtyOids, norm)) {
    return snapshot.dirtyOids[norm]
  }
  if (Object.hasOwn(snapshot.blobOids, norm)) {
    return snapshot.blobOids[norm]
  }
  return undefined
}
