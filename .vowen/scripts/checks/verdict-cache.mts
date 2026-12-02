/**
 * @file Content-addressed incremental verdict cache and LPT (Longest-Processing-
 *   Time-First) timing history for `.vowen/scripts/check.mts`.
 *   Persisted under `.cache/vowen/check-engine.json` (gitignored).
 *   Fail-closed: any edit to the check script itself, any observed input file
 *   (`deps`), any observed directory listing (`dirDeps`), or any observed
 *   domain scope (`scopes`) invalidates the cached verdict. Deterministic
 *   pure-worker failures may be replayed off CI when inputs are unchanged.
 */

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { effectiveFileOid, getScopeDigest } from './repo-snapshot.mts'
import type { RepoSnapshot } from './repo-snapshot.mts'

export const CHECK_ENGINE_CACHE_VERSION = 3
export const CHECK_ENGINE_CACHE_REL = '.cache/vowen/check-engine.json'
const ABSENT_DEP_OID = '__absent__'

export interface CachedCheckVerdict {
  readonly ok: boolean
  readonly scriptOid: string
  readonly treeFingerprint: string
  readonly output: string
  readonly deps?: Readonly<Record<string, string>> | undefined
  readonly dirDeps?: Readonly<Record<string, string>> | undefined
  readonly scopes?: Readonly<Record<string, string>> | undefined
}

export interface CheckEngineCacheState {
  readonly timings: Record<string, number>
  readonly verdicts: Record<string, CachedCheckVerdict>
  dirty: boolean
}

const dirDigestCache = new WeakMap<RepoSnapshot, Map<string, string>>()

function createEmptyState(): CheckEngineCacheState {
  return {
    timings: Object.create(null) as Record<string, number>,
    verdicts: Object.create(null) as Record<string, CachedCheckVerdict>,
    dirty: false,
  }
}

function copyValidTimings(
  raw: Record<string, unknown> | undefined,
  dest: Record<string, number>,
): void {
  if (!raw || typeof raw !== 'object') {
    return
  }
  for (const key of Object.keys(raw)) {
    const val = raw[key]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      dest[key] = val
    }
  }
}

function copyValidVerdicts(
  raw: Record<string, unknown> | undefined,
  dest: Record<string, CachedCheckVerdict>,
): void {
  if (!raw || typeof raw !== 'object') {
    return
  }
  for (const key of Object.keys(raw)) {
    const entry = raw[key] as Partial<CachedCheckVerdict> | undefined
    if (
      entry &&
      typeof entry === 'object' &&
      typeof entry.scriptOid === 'string' &&
      typeof entry.treeFingerprint === 'string' &&
      typeof entry.output === 'string'
    ) {
      dest[key] = {
        ok: entry.ok !== false,
        scriptOid: entry.scriptOid,
        treeFingerprint: entry.treeFingerprint,
        output: entry.output,
        ...(entry.deps && typeof entry.deps === 'object'
          ? { deps: entry.deps }
          : {}),
        ...(entry.dirDeps && typeof entry.dirDeps === 'object'
          ? { dirDeps: entry.dirDeps }
          : {}),
        ...(entry.scopes && typeof entry.scopes === 'object'
          ? { scopes: entry.scopes }
          : {}),
      }
    }
  }
}

export function loadCheckEngineCache(repoRoot: string): CheckEngineCacheState {
  const state = createEmptyState()
  const cachePath = path.join(repoRoot, CHECK_ENGINE_CACHE_REL)
  if (!existsSync(cachePath)) {
    return state
  }
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as {
      version?: unknown
      timings?: Record<string, unknown>
      verdicts?: Record<string, unknown>
    }
    if (parsed.version !== CHECK_ENGINE_CACHE_VERSION) {
      return state
    }
    copyValidTimings(parsed.timings, state.timings)
    copyValidVerdicts(parsed.verdicts, state.verdicts)
  } catch {
    return createEmptyState()
  }
  return state
}

export function saveCheckEngineCache(
  repoRoot: string,
  state: CheckEngineCacheState,
): void {
  if (!state.dirty) {
    return
  }
  const cachePath = path.join(repoRoot, CHECK_ENGINE_CACHE_REL)
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true })
    writeFileSync(
      cachePath,
      JSON.stringify({
        version: CHECK_ENGINE_CACHE_VERSION,
        timings: state.timings,
        verdicts: state.verdicts,
      }),
      'utf8',
    )
    state.dirty = false
  } catch {
    // Non-fatal: cache persistence is best-effort under read-only sandboxes.
  }
}

export function recordTiming(
  state: CheckEngineCacheState,
  label: string,
  ms: number,
): void {
  if (!Number.isFinite(ms) || ms < 0) {
    return
  }
  const prev = state.timings[label]
  state.timings[label] =
    prev === undefined ? Math.round(ms) : Math.round(prev * 0.7 + ms * 0.3)
  state.dirty = true
}

export function checkVerdictKey(
  scriptRelPath: string,
  extraArgs: readonly string[],
): string {
  return extraArgs.length === 0
    ? scriptRelPath
    : `${scriptRelPath}\0${extraArgs.join('\0')}`
}

function getDirectoryDigest(snapshot: RepoSnapshot, dirRel: string): string {
  let cache = dirDigestCache.get(snapshot)
  if (!cache) {
    cache = new Map<string, string>()
    dirDigestCache.set(snapshot, cache)
  }
  const existing = cache.get(dirRel)
  if (existing !== undefined) {
    return existing
  }
  const abs = dirRel === '.' ? snapshot.root : path.join(snapshot.root, dirRel)
  let digest = ABSENT_DEP_OID
  try {
    const names = readdirSync(abs).toSorted()
    const hash = createHash('sha256')
    for (let i = 0, { length } = names; i < length; i += 1) {
      hash.update(names[i]!)
      hash.update('\0')
    }
    digest = hash.digest('hex').slice(0, 16)
  } catch {
    digest = ABSENT_DEP_OID
  }
  cache.set(dirRel, digest)
  return digest
}

function allDepsMatch(
  deps: Readonly<Record<string, string>>,
  snapshot: RepoSnapshot,
): boolean {
  const keys = Object.keys(deps)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const rel = keys[i]!
    const expected = deps[rel]
    const current = effectiveFileOid(snapshot, rel)
    if (expected === ABSENT_DEP_OID) {
      if (current !== undefined || existsSync(path.join(snapshot.root, rel))) {
        return false
      }
      continue
    }
    if (current !== expected) {
      return false
    }
  }
  return true
}

function allDirDepsMatch(
  dirDeps: Readonly<Record<string, string>>,
  snapshot: RepoSnapshot,
): boolean {
  const keys = Object.keys(dirDeps)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const dirRel = keys[i]!
    if (getDirectoryDigest(snapshot, dirRel) !== dirDeps[dirRel]) {
      return false
    }
  }
  return true
}

function allScopesMatch(
  scopes: Readonly<Record<string, string>>,
  snapshot: RepoSnapshot,
): boolean {
  const keys = Object.keys(scopes)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const scope = keys[i]!
    if (getScopeDigest(snapshot, scope) !== scopes[scope]) {
      return false
    }
  }
  return true
}

function incrementalInputsMatch(
  entry: CachedCheckVerdict,
  snapshot: RepoSnapshot,
): boolean {
  const hasAny = Boolean(entry.scopes || entry.deps || entry.dirDeps)
  if (!hasAny) {
    return false
  }
  if (entry.scopes && !allScopesMatch(entry.scopes, snapshot)) {
    return false
  }
  if (entry.deps && !allDepsMatch(entry.deps, snapshot)) {
    return false
  }
  if (entry.dirDeps && !allDirDepsMatch(entry.dirDeps, snapshot)) {
    return false
  }
  return true
}

export function lookupCachedVerdict(
  state: CheckEngineCacheState,
  snapshot: RepoSnapshot,
  scriptRelPath: string,
  extraArgs: readonly string[],
  allowFailureReplay = false,
): CachedCheckVerdict | undefined {
  const key = checkVerdictKey(scriptRelPath, extraArgs)
  const entry = state.verdicts[key]
  if (!entry) {
    return undefined
  }
  if (!entry.ok && !allowFailureReplay) {
    return undefined
  }
  const currentScriptOid = effectiveFileOid(snapshot, scriptRelPath)
  if (!currentScriptOid || currentScriptOid !== entry.scriptOid) {
    return undefined
  }
  if (entry.treeFingerprint === snapshot.treeFingerprint) {
    return entry
  }
  return incrementalInputsMatch(entry, snapshot) ? entry : undefined
}

function buildScopeDigestsMap(
  snapshot: RepoSnapshot,
  scopes: readonly string[] | undefined,
): Record<string, string> | undefined {
  if (!scopes || scopes.length === 0) {
    return undefined
  }
  const map: Record<string, string> = Object.create(null)
  for (let i = 0, { length } = scopes; i < length; i += 1) {
    const scope = scopes[i]!
    const digest = getScopeDigest(snapshot, scope)
    if (digest) {
      map[scope] = digest
    }
  }
  return Object.keys(map).length > 0 ? map : undefined
}

function buildDepOidsMap(
  snapshot: RepoSnapshot,
  touchedFiles: readonly string[] | undefined,
): Record<string, string> | undefined {
  if (!touchedFiles || touchedFiles.length === 0 || touchedFiles.length > 512) {
    return undefined
  }
  const map: Record<string, string> = Object.create(null)
  for (let i = 0, { length } = touchedFiles; i < length; i += 1) {
    const rel = touchedFiles[i]!
    const oid = effectiveFileOid(snapshot, rel)
    if (oid) {
      map[rel] = oid
      continue
    }
    const abs = path.join(snapshot.root, rel)
    if (!existsSync(abs)) {
      map[rel] = ABSENT_DEP_OID
      continue
    }
    try {
      if (statSync(abs).isDirectory()) {
        continue
      }
    } catch {
      return undefined
    }
    return undefined
  }
  return Object.keys(map).length > 0 ? map : undefined
}

function buildDirDepsMap(
  snapshot: RepoSnapshot,
  touchedDirs: readonly string[] | undefined,
): Record<string, string> | undefined {
  if (!touchedDirs || touchedDirs.length === 0 || touchedDirs.length > 256) {
    return undefined
  }
  const map: Record<string, string> = Object.create(null)
  for (let i = 0, { length } = touchedDirs; i < length; i += 1) {
    const dirRel = touchedDirs[i]!
    map[dirRel] = getDirectoryDigest(snapshot, dirRel)
  }
  return Object.keys(map).length > 0 ? map : undefined
}

export function recordCheckVerdict(config: {
  state: CheckEngineCacheState
  snapshot: RepoSnapshot
  scriptRelPath: string
  extraArgs: readonly string[]
  ok: boolean
  output: string
  touchedFiles?: readonly string[] | undefined
  touchedDirs?: readonly string[] | undefined
  scopes?: readonly string[] | undefined
  deterministicFailure?: boolean | undefined
}): void {
  const {
    deterministicFailure = false,
    extraArgs,
    ok,
    output,
    scopes,
    scriptRelPath,
    snapshot,
    state,
    touchedDirs,
    touchedFiles,
  } = config
  const key = checkVerdictKey(scriptRelPath, extraArgs)
  if (!ok && !deterministicFailure) {
    if (Object.hasOwn(state.verdicts, key)) {
      delete state.verdicts[key]
      state.dirty = true
    }
    return
  }
  const scriptOid = effectiveFileOid(snapshot, scriptRelPath)
  if (!scriptOid) {
    return
  }
  const scopeDigests = buildScopeDigestsMap(snapshot, scopes)
  const deps = buildDepOidsMap(snapshot, touchedFiles)
  const dirDeps = buildDirDepsMap(snapshot, touchedDirs)
  // If files were touched but one was untrackable, only keep scopes if present.
  const filesFailed = Boolean(touchedFiles && touchedFiles.length > 0 && !deps)
  state.verdicts[key] = {
    ok,
    scriptOid,
    treeFingerprint: snapshot.treeFingerprint,
    output,
    ...(scopeDigests ? { scopes: scopeDigests } : {}),
    ...(!filesFailed && deps ? { deps } : {}),
    ...(!filesFailed && dirDeps ? { dirDeps } : {}),
  }
  state.dirty = true
}

function fileMatchesScope(rel: string, scope: string): boolean {
  switch (scope) {
    case 'hooks': {
      return (
        rel.startsWith('packages/ai/catalog/hooks/') ||
        rel.startsWith('.claude/hooks/')
      )
    }
    case 'skills': {
      return (
        rel.startsWith('packages/ai/catalog/skills/') ||
        rel.startsWith('.claude/skills/')
      )
    }
    case 'docs': {
      return rel.endsWith('.md') || rel.endsWith('.mdx')
    }
    case 'json': {
      return rel.endsWith('.json') || rel.endsWith('.jsonc')
    }
    case 'yaml': {
      return rel.endsWith('.yml') || rel.endsWith('.yaml')
    }
    case 'code': {
      return /\.[cm]?[jt]sx?$/.test(rel)
    }
    default: {
      return true
    }
  }
}

export function isCheckAffectedByFiles(
  state: CheckEngineCacheState,
  scriptRelPath: string,
  extraArgs: readonly string[],
  dirtyRelPaths: readonly string[],
): boolean {
  if (dirtyRelPaths.length === 0) {
    return false
  }
  const entry = state.verdicts[checkVerdictKey(scriptRelPath, extraArgs)]
  if (!entry) {
    return true
  }
  const hasGraph = Boolean(entry.deps || entry.dirDeps || entry.scopes)
  if (!hasGraph) {
    return true
  }
  for (let i = 0, { length } = dirtyRelPaths; i < length; i += 1) {
    const rel = dirtyRelPaths[i]!
    if (rel === scriptRelPath) {
      return true
    }
    if (entry.deps && Object.hasOwn(entry.deps, rel)) {
      return true
    }
    if (entry.dirDeps) {
      const parent = path.posix.dirname(rel)
      if (Object.hasOwn(entry.dirDeps, parent)) {
        return true
      }
    }
    if (entry.scopes) {
      for (const scope of Object.keys(entry.scopes)) {
        if (fileMatchesScope(rel, scope)) {
          return true
        }
      }
    }
  }
  return false
}

export function sortStepsLpt<T>(
  items: readonly T[],
  labelOf: (item: T) => string | undefined,
  timings: Readonly<Record<string, number>>,
): T[] {
  if (items.length <= 1) {
    return [...items]
  }
  return items
    .map((item, index) => {
      const label = labelOf(item)
      const weight = label !== undefined ? (timings[label] ?? -1) : -1
      return { index, item, weight }
    })
    .toSorted((left, right) =>
      right.weight !== left.weight
        ? right.weight - left.weight
        : left.index - right.index,
    )
    .map(entry => entry.item)
}
