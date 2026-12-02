/**
 * @file Content-OID clean-blob incremental cache (`.cache/code-is-law/clean-blobs.json`)
 *   for heavy multi-thousand-file scans (`test-hygiene`, `template-hygiene`).
 *   A tracked file is skipped only when:
 *   1. `VOWEN_NO_CACHE` is not enabled,
 *   2. its Git blob OID from `.git/index` is recorded clean for the scope, and
 *   3. it is NOT in the working-tree dirty set (`git diff-files --name-only`).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { getGitDirtyFiles } from './git-index.mts'
import type { RepoFileIndex } from './shared.mts'

export const CLEAN_BLOB_CACHE_REL = '.cache/code-is-law/clean-blobs.json'
export const CLEAN_BLOB_CACHE_VERSION = 1
export const SCRIPT_CATALOG_CACHE_REL = '.cache/code-is-law/script-catalog.json'
export const SCRIPT_CATALOG_CACHE_VERSION = 1
export const SKILLS_CACHE_REL = '.cache/code-is-law/skills-cache.json'
export const SKILLS_CACHE_VERSION = 1
export const GIT_EMPTY_BLOB_OID = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'

export interface CleanBlobCacheState {
  scopes: Map<string, Set<string>>
  dirty: boolean
  deferSave?: boolean
}

export interface BoundCleanBlobScope {
  isClean: (relFile: string) => boolean
  markClean: (relFile: string) => void
  flush: () => void
}

export interface CachedSkillRecord {
  slug: string
  relLinks: string[]
}

export interface SkillsCacheState {
  entries: Map<string, CachedSkillRecord>
  dirty: boolean
}

export interface CachedScriptCatalogRecord {
  isCli: boolean
  describe: string
  help?: string
  heavyJob?: string
  exports: string[]
}

export interface ScriptCatalogCacheState {
  entries: Map<string, CachedScriptCatalogRecord>
  dirty: boolean
}

export function isCleanBlobCacheDisabled(): boolean {
  const raw = process.env.VOWEN_NO_CACHE
  return raw === '1' || raw === 'true'
}

function parseCleanBlobCacheText(raw: string): CleanBlobCacheState {
  const scopes = new Map<string, Set<string>>()
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown
      scopes?: Record<string, unknown>
    }
    if (
      parsed.version !== CLEAN_BLOB_CACHE_VERSION ||
      !parsed.scopes ||
      typeof parsed.scopes !== 'object'
    ) {
      return { scopes, dirty: false }
    }
    const rawScopes = parsed.scopes
    for (const scope in rawScopes) {
      const list = rawScopes[scope]
      if (!Array.isArray(list)) continue
      const set = new Set<string>()
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i]
        if (typeof item === 'string') set.add(item)
      }
      scopes.set(scope, set)
    }
  } catch {
    // Ignore corrupt cache files; next scan rebuilds cleanly.
  }
  return { scopes, dirty: false }
}

function loadCacheFileSync<T>(
  rootDir: string,
  relPath: string,
  empty: () => T,
  parse: (raw: string) => T,
): T {
  if (isCleanBlobCacheDisabled()) {
    return empty()
  }
  const abs = path.resolve(rootDir, relPath)
  return existsSync(abs) ? parse(readFileSync(abs, 'utf8')) : empty()
}

async function loadCacheFileAsync<T>(
  rootDir: string,
  relPath: string,
  empty: () => T,
  parse: (raw: string) => T,
): Promise<T> {
  if (isCleanBlobCacheDisabled()) {
    return empty()
  }
  try {
    return parse(await readFile(path.resolve(rootDir, relPath), 'utf8'))
  } catch {
    return empty()
  }
}

function emptyBlobCache(): CleanBlobCacheState {
  return { scopes: new Map(), dirty: false }
}
const emptyCatalogCache = (): ScriptCatalogCacheState => ({
  entries: new Map(),
  dirty: false,
})
const emptySkillsCache = (): SkillsCacheState => ({
  entries: new Map(),
  dirty: false,
})

export const loadCleanBlobCache = (rootDir: string): CleanBlobCacheState =>
  loadCacheFileSync(rootDir, CLEAN_BLOB_CACHE_REL, emptyBlobCache, parseCleanBlobCacheText)

export const loadCleanBlobCacheAsync = (rootDir: string): Promise<CleanBlobCacheState> =>
  loadCacheFileAsync(rootDir, CLEAN_BLOB_CACHE_REL, emptyBlobCache, parseCleanBlobCacheText)

function writeCacheJson(rootDir: string, relPath: string, payload: unknown): void {
  const abs = path.resolve(rootDir, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, JSON.stringify(payload), 'utf8')
}

export function saveCleanBlobCache(
  rootDir: string,
  state: CleanBlobCacheState,
  force = false,
): void {
  if (!state.dirty || isCleanBlobCacheDisabled() || (state.deferSave && !force)) {
    return
  }
  const serialized: Record<string, string[]> = {}
  for (const [scope, oids] of state.scopes) {
    serialized[scope] = [...oids].toSorted()
  }
  writeCacheJson(rootDir, CLEAN_BLOB_CACHE_REL, {
    version: CLEAN_BLOB_CACHE_VERSION,
    scopes: serialized,
  })
  state.dirty = false
}

export function getOrLoadCleanBlobCache(
  rootDir: string,
  index: RepoFileIndex | undefined,
): CleanBlobCacheState | undefined {
  if (!index || isCleanBlobCacheDisabled()) {
    return undefined
  }
  if (!index.cleanBlobs) {
    index.cleanBlobs = loadCleanBlobCache(rootDir)
  }
  return index.cleanBlobs
}

export function isCleanTrackedBlob(
  index: RepoFileIndex | undefined,
  scope: string,
  relFile: string,
): boolean {
  if (!index || isCleanBlobCacheDisabled()) {
    return false
  }
  const oid = index.gitSnapshot?.blobOids?.get(relFile)
  if (!oid || !index.dirtyFiles || index.dirtyFiles.has(relFile)) {
    return false
  }
  return index.cleanBlobs?.scopes.get(scope)?.has(oid) === true
}

export function markCleanTrackedBlob(
  index: RepoFileIndex | undefined,
  scope: string,
  relFile: string,
): void {
  if (!index || isCleanBlobCacheDisabled() || !index.cleanBlobs) {
    return
  }
  const oid = index.gitSnapshot?.blobOids?.get(relFile)
  if (!oid || !index.dirtyFiles || index.dirtyFiles.has(relFile)) {
    return
  }
  let set = index.cleanBlobs.scopes.get(scope)
  if (!set) {
    set = new Set<string>()
    index.cleanBlobs.scopes.set(scope, set)
  }
  if (!set.has(oid)) {
    set.add(oid)
    index.cleanBlobs.dirty = true
  }
}

export function hasWarmBlobCacheScope(
  rootDir: string,
  scope: string,
): boolean {
  if (isCleanBlobCacheDisabled()) {
    return false
  }
  const loaded = loadCleanBlobCache(rootDir)
  return (loaded.scopes.get(scope)?.size ?? 0) > 0
}

function parseScriptCatalogCacheText(raw: string): ScriptCatalogCacheState {
  const entries = new Map<string, CachedScriptCatalogRecord>()
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown
      entries?: Record<string, unknown>
    }
    if (
      parsed.version !== SCRIPT_CATALOG_CACHE_VERSION ||
      !parsed.entries ||
      typeof parsed.entries !== 'object'
    ) {
      return { entries, dirty: false }
    }
    const rawEntries = parsed.entries
    for (const oid in rawEntries) {
      const rawRec = rawEntries[oid]
      if (rawRec && typeof rawRec === 'object') {
        const rec = rawRec as Record<string, unknown>
        if (
          typeof rec.isCli === 'boolean' &&
          typeof rec.describe === 'string' &&
          Array.isArray(rec.exports)
        ) {
          entries.set(oid, {
            isCli: rec.isCli,
            describe: rec.describe,
            ...(typeof rec.help === 'string' ? { help: rec.help } : {}),
            ...(typeof rec.heavyJob === 'string'
              ? { heavyJob: rec.heavyJob }
              : {}),
            exports: rec.exports.filter((x): x is string => typeof x === 'string'),
          })
        }
      }
    }
  } catch {
    // Ignore corrupt catalog cache; rebuild cleanly.
  }
  return { entries, dirty: false }
}

export const loadScriptCatalogCache = (rootDir: string): ScriptCatalogCacheState =>
  loadCacheFileSync(rootDir, SCRIPT_CATALOG_CACHE_REL, emptyCatalogCache, parseScriptCatalogCacheText)

export const loadScriptCatalogCacheAsync = (
  rootDir: string,
): Promise<ScriptCatalogCacheState> =>
  loadCacheFileAsync(rootDir, SCRIPT_CATALOG_CACHE_REL, emptyCatalogCache, parseScriptCatalogCacheText)

export function openCleanBlobScope(
  rootDir: string,
  index: RepoFileIndex | undefined,
  scope: string,
): BoundCleanBlobScope | undefined {
  const blobCache = getOrLoadCleanBlobCache(rootDir, index)
  if (!blobCache || !index) {
    return undefined
  }
  const blobOids = index.gitSnapshot?.blobOids
  if (!blobOids) {
    return undefined
  }
  const dirtyFiles = index.dirtyFiles ?? getGitDirtyFiles(rootDir)
  if (!dirtyFiles) {
    return undefined
  }
  let scopeSet = blobCache.scopes.get(scope)
  return {
    isClean(relFile: string): boolean {
      if (!scopeSet || dirtyFiles.has(relFile)) {
        return false
      }
      const oid = blobOids.get(relFile)
      return oid !== undefined && scopeSet.has(oid)
    },
    markClean(relFile: string): void {
      if (dirtyFiles.has(relFile)) {
        return
      }
      const oid = blobOids.get(relFile)
      if (!oid) {
        return
      }
      if (!scopeSet) {
        scopeSet = new Set<string>()
        blobCache.scopes.set(scope, scopeSet)
      }
      if (!scopeSet.has(oid)) {
        scopeSet.add(oid)
        blobCache.dirty = true
      }
    },
    flush(): void {
      saveCleanBlobCache(rootDir, blobCache)
    },
  }
}

function parseSkillsCacheText(raw: string): SkillsCacheState {
  const entries = new Map<string, CachedSkillRecord>()
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown
      entries?: Record<string, unknown>
    }
    if (
      parsed.version !== SKILLS_CACHE_VERSION ||
      !parsed.entries ||
      typeof parsed.entries !== 'object'
    ) {
      return { entries, dirty: false }
    }
    const rawEntries = parsed.entries
    for (const oid in rawEntries) {
      const rawRec = rawEntries[oid]
      if (rawRec && typeof rawRec === 'object') {
        const rec = rawRec as Record<string, unknown>
        if (typeof rec.slug === 'string' && Array.isArray(rec.relLinks)) {
          entries.set(oid, {
            slug: rec.slug,
            relLinks: rec.relLinks.filter(
              (x): x is string => typeof x === 'string',
            ),
          })
        }
      }
    }
  } catch {
    // Ignore corrupt skills cache; rebuild cleanly.
  }
  return { entries, dirty: false }
}

export const loadSkillsCache = (rootDir: string): SkillsCacheState =>
  loadCacheFileSync(rootDir, SKILLS_CACHE_REL, emptySkillsCache, parseSkillsCacheText)

export const loadSkillsCacheAsync = (rootDir: string): Promise<SkillsCacheState> =>
  loadCacheFileAsync(rootDir, SKILLS_CACHE_REL, emptySkillsCache, parseSkillsCacheText)

export function saveSkillsCache(
  rootDir: string,
  state: SkillsCacheState,
): void {
  if (!state.dirty || isCleanBlobCacheDisabled()) {
    return
  }
  writeCacheJson(rootDir, SKILLS_CACHE_REL, {
    version: SKILLS_CACHE_VERSION,
    entries: Object.fromEntries(state.entries),
  })
  state.dirty = false
}

export function selectHotFilesToPrewarm(index: RepoFileIndex): string[] {
  const hot: string[] = []
  for (const rootFile of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.gitmodules']) {
    if (index.fileSet.has(rootFile)) hot.push(rootFile)
  }
  for (const item of index.dirChildren.get('') ?? []) {
    if (item.base.startsWith('tsconfig') && item.base.endsWith('.json')) hot.push(item.rel)
  }
  const hasWarmSourceCache = Boolean(
    index.cleanBlobs?.scopes.get('text-hygiene')?.size && index.dirtyFiles,
  )
  const hasWarmPublicCache = Boolean(
    index.cleanBlobs?.scopes.get('public-surface')?.size && index.dirtyFiles,
  )
  for (const topDir of ['src', 'scripts', 'agents', '.github']) {
    for (const item of index.byTopDir.get(topDir) ?? []) {
      if (!/\.(?:mts|mjs|ts|js|md|yml|yaml|json)$/u.test(item.base)) continue
      if (topDir === 'agents' && hasWarmPublicCache && isCleanTrackedBlob(index, 'public-surface', item.rel)) continue
      if (hasWarmSourceCache && topDir !== '.github' && topDir !== 'agents' && isCleanTrackedBlob(index, 'text-hygiene', item.rel)) continue
      hot.push(item.rel)
    }
  }
  const hasWarmSkillsCache = Boolean(
    index.skillsCache?.entries.size && index.dirtyFiles,
  )
  for (const rel of index.byBase.get('package.json') ?? []) {
    if (rel.startsWith('packages/') && rel.indexOf('/', 9) === rel.length - 13) hot.push(rel)
  }
  for (const rel of index.byBase.get('SKILL.md') ?? []) {
    if (!rel.startsWith('packages/ai/catalog/skills/')) continue
    const oid =
      hasWarmSkillsCache && !index.dirtyFiles!.has(rel)
        ? index.gitSnapshot?.blobOids?.get(rel)
        : undefined
    if (!oid || !index.skillsCache!.entries.has(oid)) hot.push(rel)
  }
  for (const item of index.bySubDir.get('packages/check') ?? []) {
    if (
      /\.(?:mts|mjs|ts|js|json|md)$/u.test(item.base) &&
      !(hasWarmSourceCache && isCleanTrackedBlob(index, 'text-hygiene', item.rel))
    ) {
      hot.push(item.rel)
    }
  }
  const hasWarmProseCache = Boolean(
    index.cleanBlobs?.scopes.get('prose-recipes:6')?.size && index.dirtyFiles,
  )
  if (!hasWarmProseCache) {
    for (const item of index.bySubDir.get('packages/ai') ?? []) {
      if (item.base.endsWith('.md') && item.base !== 'SKILL.md' && item.rel.startsWith('packages/ai/catalog/skills/')) {
        hot.push(item.rel)
      }
    }
  }
  if (!hasWarmPublicCache) {
    if (index.fileSet.has('README.md')) hot.push('README.md')
    for (const item of index.byTopDir.get('docs') ?? []) {
      if (item.base.endsWith('.md')) hot.push(item.rel)
    }
    for (const item of index.bySubDir.get('.config/rolldown') ?? []) {
      if (item.base.endsWith('.mts') || item.base.endsWith('.mjs')) hot.push(item.rel)
    }
    for (const item of index.byTopDir.get('bundles') ?? []) {
      if (item.base === 'bundle.json') hot.push(item.rel)
    }
  }
  const hasWarmTemplateCache = Boolean(
    index.cleanBlobs?.scopes.get('template-hygiene')?.size && index.dirtyFiles,
  )
  for (const item of index.byTopDir.get('template') ?? []) {
    if (item.base.endsWith('.json') && !(hasWarmTemplateCache && isCleanTrackedBlob(index, 'template-hygiene', item.rel))) {
      hot.push(item.rel)
    }
  }
  return hot
}

export function saveScriptCatalogCache(
  rootDir: string,
  state: ScriptCatalogCacheState,
): void {
  if (!state.dirty || isCleanBlobCacheDisabled()) {
    return
  }
  writeCacheJson(rootDir, SCRIPT_CATALOG_CACHE_REL, {
    version: SCRIPT_CATALOG_CACHE_VERSION,
    entries: Object.fromEntries(state.entries),
  })
  state.dirty = false
}
