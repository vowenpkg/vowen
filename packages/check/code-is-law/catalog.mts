#!/usr/bin/env node
/**
 * @file Discover committed `.mts` scripts and emit a compact typed catalog
 *   (JSON or `.d.ts`) so agents reuse existing repo code instead of writing
 *   throwaway one-liners on the fly.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import {
  isCleanBlobCacheDisabled,
  loadScriptCatalogCache,
  loadScriptCatalogCacheAsync,
  saveScriptCatalogCache,
} from './blob-cache.mts'
import type { CachedScriptCatalogRecord } from './blob-cache.mts'
import { inspectScriptSource } from './catalog-inspect.mts'
import type { ScriptCatalogEntry } from './catalog-inspect.mts'
import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT } from './runtime.mts'

export { inspectScriptSource }
export type { ScriptCatalogEntry }
import { isMainModule } from './runtime.mts'
import { runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  DEFAULT_SKIP_DIRS,
  collectFiles,
  getActiveRepoFileIndex,
  getGitBlobOids,
  getGitDirtyFiles,
  hasRepoFile,
  loadGitSnapshotAsync,
  prefetchGitDirtyFilesAsync,
  readFlagValue,
  readTextCached,
} from './shared.mts'

export const DEFAULT_CATALOG_PATH = 'data/scripts-catalog.generated.json'

export interface ScriptCatalog {
  schemaVersion: 1
  scriptCount: number
  cliCount: number
  tasks: string[]
  scripts: ScriptCatalogEntry[]
}

export function findUndocumentedClis(catalog: ScriptCatalog): string[] {
  return catalog.scripts
    .filter(entry => entry.isCli && !entry.describe.trim())
    .map(entry => entry.path)
    .toSorted()
}

export function inspectScriptFile(
  rootDir: string,
  relPath: string,
): ScriptCatalogEntry {
  return inspectScriptSource(relPath, readTextCached(rootDir, relPath))
}

function readRepositoryTasks(rootDir: string): string[] {
  const relPath = '.config/repository-commands.json'
  if (!hasRepoFile(rootDir, relPath)) {
    return []
  }
  const parsed = readJsonCached(rootDir, relPath) as {
    tasks?: Record<string, unknown>
  }
  return Object.keys(parsed.tasks ?? {}).toSorted()
}

function collectCatalogFiles(
  rootDir: string,
  roots: readonly string[],
): string[] {
  const files: string[] = []
  for (const relRoot of roots) {
    collectFiles(
      rootDir,
      path.join(rootDir, relRoot),
      name => name.endsWith('.mts') && !name.endsWith('.test.mts'),
      files,
    )
  }
  files.sort()
  return files
}

function toCatalogEntry(
  relPath: string,
  rec: CachedScriptCatalogRecord,
): ScriptCatalogEntry {
  return { path: relPath, ...rec }
}

function toCachedRecord(entry: ScriptCatalogEntry): CachedScriptCatalogRecord {
  const { path: _path, ...rec } = entry
  return rec
}

export function buildScriptCatalog(
  rootDir = REPO_ROOT,
  roots: readonly string[] = ['scripts', '.vowen/scripts'],
): ScriptCatalog {
  const index = getActiveRepoFileIndex(rootDir)
  const files = collectCatalogFiles(rootDir, roots)
  const useCache = !isCleanBlobCacheDisabled()
  const blobOids = useCache ? getGitBlobOids(rootDir) : undefined
  const dirtyFiles = blobOids ? getGitDirtyFiles(rootDir) : undefined
  const cache =
    blobOids && dirtyFiles
      ? (index?.scriptCatalogCache ?? loadScriptCatalogCache(rootDir))
      : undefined
  const scripts = cache
    ? files.map(file => {
        const oid = dirtyFiles!.has(file) ? undefined : blobOids!.get(file)
        const hit = oid ? cache.entries.get(oid) : undefined
        if (hit) {
          return toCatalogEntry(file, hit)
        }
        const entry = inspectScriptFile(rootDir, file)
        if (oid) {
          cache.entries.set(oid, toCachedRecord(entry))
          cache.dirty = true
        }
        return entry
      })
    : files.map(file => inspectScriptFile(rootDir, file))
  if (cache) {
    saveScriptCatalogCache(rootDir, cache)
  }
  return {
    schemaVersion: 1,
    scriptCount: scripts.length,
    cliCount: scripts.filter(entry => entry.isCli).length,
    tasks: readRepositoryTasks(rootDir),
    scripts,
  }
}

async function walkCatalogDirAsync(
  currentDir: string,
  relDir: string,
  out: string[],
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  const subdirs: Promise<void>[] = []
  for (const entry of entries) {
    const name = entry.name
    if (DEFAULT_SKIP_DIRS.has(name)) {
      continue
    }
    const rel = relDir ? `${relDir}/${name}` : name
    if (entry.isDirectory()) {
      subdirs.push(walkCatalogDirAsync(path.join(currentDir, name), rel, out))
    } else if (
      entry.isFile() &&
      name.endsWith('.mts') &&
      !name.endsWith('.test.mts')
    ) {
      out.push(rel)
    }
  }
  if (subdirs.length > 0) {
    await Promise.all(subdirs)
  }
}

async function collectCatalogFilesAsync(
  rootDir: string,
  roots: readonly string[],
): Promise<string[]> {
  const files: string[] = []
  await Promise.all(
    roots.map(relRoot => {
      const abs = path.join(rootDir, relRoot)
      if (!existsSync(abs)) {
        return Promise.resolve()
      }
      return walkCatalogDirAsync(abs, relRoot.replace(/\/+$/u, ''), files)
    }),
  )
  files.sort()
  return files
}

async function runBoundedAsync(
  total: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
): Promise<void> {
  if (total === 0) {
    return
  }
  const limit = Math.max(1, Math.min(concurrency, total))
  let cursor = 0
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (cursor < total) {
        const i = cursor
        cursor += 1
        await worker(i)
      }
    }),
  )
}

export async function buildScriptCatalogAsync(
  rootDir = REPO_ROOT,
  roots: readonly string[] = ['scripts', '.vowen/scripts'],
  concurrency = 64,
): Promise<ScriptCatalog> {
  const index = getActiveRepoFileIndex(rootDir)
  const useCache = !isCleanBlobCacheDisabled()
  let files: string[]
  let blobOids: ReadonlyMap<string, string> | undefined
  let dirtyFiles: ReadonlySet<string> | undefined
  let preloadedCache: ReturnType<typeof loadScriptCatalogCache> | undefined
  if (index) {
    files = collectCatalogFiles(rootDir, roots)
    blobOids = useCache ? getGitBlobOids(rootDir) : undefined
    dirtyFiles = blobOids
      ? index.dirtyFiles !== undefined
        ? (index.dirtyFiles ?? undefined)
        : ((await prefetchGitDirtyFilesAsync(rootDir, roots)) ?? undefined)
      : undefined
    preloadedCache = index.scriptCatalogCache
  } else {
    const [foundFiles, snap, dirty, loadedCache] = await Promise.all([
      collectCatalogFilesAsync(rootDir, roots),
      useCache ? loadGitSnapshotAsync(rootDir) : Promise.resolve(null),
      useCache ? prefetchGitDirtyFilesAsync(rootDir, roots) : Promise.resolve(null),
      useCache ? loadScriptCatalogCacheAsync(rootDir) : Promise.resolve(undefined),
    ])
    files = foundFiles
    blobOids = snap?.blobOids
    dirtyFiles = dirty ?? undefined
    preloadedCache = loadedCache
  }
  const cache =
    blobOids && dirtyFiles
      ? (preloadedCache ?? loadScriptCatalogCache(rootDir))
      : undefined
  const scripts = new Array<ScriptCatalogEntry>(files.length)
  if (!cache) {
    await runBoundedAsync(files.length, concurrency, async i => {
      const relPath = files[i]!
      const source =
        index?.textCache.get(relPath) ??
        (await readFile(path.join(rootDir, relPath), 'utf8'))
      scripts[i] = inspectScriptSource(relPath, source)
    })
  } else {
    const pending: Array<{ i: number; relPath: string; oid?: string }> = []
    for (let i = 0; i < files.length; i += 1) {
      const relPath = files[i]!
      const oid = dirtyFiles!.has(relPath) ? undefined : blobOids!.get(relPath)
      const hit = oid ? cache.entries.get(oid) : undefined
      if (hit) {
        scripts[i] = toCatalogEntry(relPath, hit)
      } else {
        pending.push({ i, relPath, ...(oid ? { oid } : {}) })
      }
    }
    await runBoundedAsync(pending.length, concurrency, async p => {
      const item = pending[p]!
      const source =
        index?.textCache.get(item.relPath) ??
        (await readFile(path.join(rootDir, item.relPath), 'utf8'))
      const entry = inspectScriptSource(item.relPath, source)
      scripts[item.i] = entry
      if (item.oid) {
        cache.entries.set(item.oid, toCachedRecord(entry))
        cache.dirty = true
      }
    })
    saveScriptCatalogCache(rootDir, cache)
  }
  return {
    schemaVersion: 1,
    scriptCount: scripts.length,
    cliCount: scripts.filter(entry => entry.isCli).length,
    tasks: readRepositoryTasks(rootDir),
    scripts,
  }
}

export function renderCatalogJson(catalog: ScriptCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`
}

export function renderCatalogDts(catalog: ScriptCatalog): string {
  const lines: string[] = [
    '// Auto-generated by scripts/code-is-law/catalog.mts — do not edit by hand.',
    '// Progressive-disclosure index of committed .mts scripts for agents.',
    '',
    'export interface RepoScriptCatalog {',
  ]
  for (const entry of catalog.scripts) {
    const label =
      entry.describe || (entry.isCli ? 'CLI script' : 'Helper module')
    lines.push(`  /** ${label.replace(/\*\//gu, '* /')} */`)
    const exportUnion =
      entry.exports.length > 0
        ? entry.exports.map(name => `'${name}'`).join(' | ')
        : 'never'
    lines.push(
      `  '${entry.path}': { cli: ${entry.isCli}; exports: ${exportUnion} }`,
    )
  }
  lines.push('}')
  lines.push('')
  const taskUnion =
    catalog.tasks.length > 0
      ? catalog.tasks.map(task => `'${task}'`).join(' | ')
      : 'never'
  lines.push(`export type RepositoryTaskName = ${taskUnion}`)
  lines.push('')
  return lines.join('\n')
}

export function findCatalogMatches(
  catalog: ScriptCatalog,
  query: string,
): ScriptCatalogEntry[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_-]+/u)
    .filter(term => term.length > 1)
  if (terms.length === 0) {
    return []
  }
  return catalog.scripts.filter(entry => {
    const haystack =
      `${entry.path} ${entry.describe} ${entry.exports.join(' ')}`.toLowerCase()
    return terms.some(term => haystack.includes(term))
  })
}

export function isCatalogCurrent(
  existing: string,
  expected: string,
  isDts = false,
): boolean {
  if (existing === expected) {
    return true
  }
  if (isDts || !existing.trim()) {
    return false
  }
  try {
    return (
      JSON.stringify(JSON.parse(existing)) ===
      JSON.stringify(JSON.parse(expected))
    )
  } catch {
    return false
  }
}

export function runCatalogCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const catalog = buildScriptCatalog(rootDir)
  const outRel = readFlagValue(args, '--out') ?? DEFAULT_CATALOG_PATH
  const outPath = path.resolve(rootDir, outRel)
  const findQuery = readFlagValue(args, '--find')

  if (findQuery) {
    const matches = findCatalogMatches(catalog, findQuery)
    if (args.includes('--json')) {
      console.log(JSON.stringify(matches, null, 2))
    } else if (matches.length === 0) {
      console.log(
        `No scripts matched "${findQuery}". Scaffold one with: node scripts/code-is-law/scaffold.mts <name>`,
      )
    } else {
      for (const entry of matches) {
        console.log(
          `${entry.path}${entry.describe ? ` — ${entry.describe}` : ''}`,
        )
      }
    }
    return 0
  }

  const isDts = args.includes('--dts')
  const content = isDts ? renderCatalogDts(catalog) : renderCatalogJson(catalog)

  if (args.includes('--check')) {
    const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
    if (!isCatalogCurrent(existing, content, isDts)) {
      console.error(
        `Script catalog is stale: ${outRel}. Refresh with: node scripts/code-is-law/catalog.mts --write`,
      )
      return 1
    }
    if (!args.includes('--quiet')) {
      console.log(
        `Script catalog is current (${catalog.scriptCount} scripts, ${catalog.cliCount} CLIs).`,
      )
    }
    return 0
  }

  if (args.includes('--write')) {
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, content, 'utf8')
    console.log(
      `Wrote ${outRel} (${catalog.scriptCount} scripts, ${catalog.cliCount} CLIs).`,
    )
    return 0
  }

  process.stdout.write(content)
  return 0
}

const meta: ScriptMeta = {
  describe:
    'Build, query, or verify the typed catalog of committed .mts scripts',
  help: 'Usage: node scripts/code-is-law/catalog.mts [--write|--check|--dts|--json|--find <query>|--out <path>]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCatalogCli, meta)
}
