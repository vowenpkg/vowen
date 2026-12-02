#!/usr/bin/env node
// max-file-lines: cli-orchestrator: cohesive script catalog discovery, validation, and output generation.
/**
 * @file Discover committed `.mts` scripts and emit a compact typed catalog
 *   (JSON or `.d.ts`) so agents reuse existing repo code instead of writing
 *   throwaway one-liners on the fly.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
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
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export { inspectScriptSource }
export type { ScriptCatalogEntry }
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
  toPosix,
} from './shared.mts'

export const DEFAULT_CATALOG_PATH = 'data/scripts-catalog.generated.json'

const SCRIPTS_TREE_SKIP_DIRS = new Set(
  [...DEFAULT_SKIP_DIRS].filter(name => name !== 'build'),
)

const TEMPLATE_PLACEHOLDER_RE = /\$\{[^}]+\}/u

export interface ScriptCatalog {
  schemaVersion: 1
  scriptCount: number
  cliCount: number
  tasks: string[]
  scripts: ScriptCatalogEntry[]
}

export interface CatalogQualityIssue {
  path: string
  reason: string
}

export interface CatalogQualityReport {
  ok: boolean
  issues: CatalogQualityIssue[]
}

export function findUndocumentedClis(catalog: ScriptCatalog): string[] {
  return catalog.scripts
    .filter(entry => entry.isCli && !entry.describe.trim())
    .map(entry => entry.path)
    .toSorted()
}

export function validateCatalogQuality(
  catalog: ScriptCatalog,
): CatalogQualityReport {
  const issues: CatalogQualityIssue[] = []
  for (const entry of catalog.scripts) {
    if (!entry.isCli) {
      continue
    }
    if (!entry.describe.trim()) {
      issues.push({
        path: entry.path,
        reason: 'CLI script is missing describe metadata or leading comment',
      })
    } else if (TEMPLATE_PLACEHOLDER_RE.test(entry.describe)) {
      issues.push({
        path: entry.path,
        reason: `CLI describe contains unresolved template placeholder: ${entry.describe}`,
      })
    }
    if (entry.help && TEMPLATE_PLACEHOLDER_RE.test(entry.help)) {
      issues.push({
        path: entry.path,
        reason: `CLI help contains unresolved template placeholder: ${entry.help}`,
      })
    }
  }
  return { ok: issues.length === 0, issues }
}

export function inspectScriptFile(
  rootDir: string,
  relPath: string,
): ScriptCatalogEntry {
  return inspectScriptSource(relPath, readTextCached(rootDir, relPath))
}

function skipDirsForCatalogRoot(relRoot: string): ReadonlySet<string> {
  const normalized = toPosix(relRoot).replace(/\/+$/u, '')
  return normalized === 'scripts' || normalized.endsWith('/scripts')
    ? SCRIPTS_TREE_SKIP_DIRS
    : DEFAULT_SKIP_DIRS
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

function readPackageScriptMap(rootDir: string): Map<string, string> {
  const pkgPath = path.join(rootDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return new Map()
  }
  const best = new Map<string, { name: string; commandLength: number }>()
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, unknown>
    }
    for (const [name, cmd] of Object.entries(parsed.scripts ?? {})) {
      if (typeof cmd !== 'string') {
        continue
      }
      const match = /(?:^|\s)node\s+(?:\.\/)?([^\s'"]+\.mts)\b/u.exec(cmd)
      const relPath = match?.[1] ? toPosix(match[1]) : undefined
      if (!relPath) {
        continue
      }
      const existing = best.get(relPath)
      if (
        !existing ||
        cmd.length < existing.commandLength ||
        (cmd.length === existing.commandLength && name < existing.name)
      ) {
        best.set(relPath, { name, commandLength: cmd.length })
      }
    }
  } catch {
    return new Map()
  }
  return new Map([...best.entries()].map(([k, v]) => [k, v.name]))
}

function resolveVowenImportTarget(
  relPath: string,
  specifier: string,
): string | undefined {
  const resolved = toPosix(
    path.posix.normalize(
      path.posix.join(path.posix.dirname(relPath), specifier),
    ),
  )
  return resolved.startsWith('.vowen/scripts/') ? resolved : undefined
}

function extractWrappedVowenTarget(
  relPath: string,
  source: string,
): { targetRelPath: string; starExport: boolean } | undefined {
  if (relPath.startsWith('.vowen/')) {
    return undefined
  }
  const starMatch =
    /^export\s+\*\s+from\s+['"]([^'"]+\.vowen\/scripts\/[^'"]+\.mts)['"]/mu.exec(
      source,
    )
  if (starMatch?.[1]) {
    const resolved = resolveVowenImportTarget(relPath, starMatch[1])
    if (resolved) {
      return { targetRelPath: resolved, starExport: true }
    }
  }
  const namedMatch =
    /^export\s+\{[^}]*\}\s+from\s+['"]([^'"]+\.vowen\/scripts\/[^'"]+\.mts)['"]/mu.exec(
      source,
    )
  if (namedMatch?.[1]) {
    const resolved = resolveVowenImportTarget(relPath, namedMatch[1])
    if (resolved) {
      return { targetRelPath: resolved, starExport: false }
    }
  }
  const importRe =
    /^import\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"]([^'"]+\.vowen\/scripts\/[^'"]+\.mts)['"]/gmu
  let importMatch = importRe.exec(source)
  while (importMatch !== null) {
    if (importMatch[1]) {
      const resolved = resolveVowenImportTarget(relPath, importMatch[1])
      if (resolved && resolved === `.vowen/${relPath}`) {
        return { targetRelPath: resolved, starExport: false }
      }
    }
    importMatch = importRe.exec(source)
  }
  return undefined
}

function mergeWrappedEntry(
  entry: ScriptCatalogEntry,
  targetEntry: ScriptCatalogEntry,
  starExport: boolean,
): void {
  if (starExport) {
    entry.exports = [
      ...new Set([...entry.exports, ...targetEntry.exports]),
    ].toSorted()
  }
  entry.describe ||= targetEntry.describe
  entry.help ??= targetEntry.help
  entry.heavyJob ??= targetEntry.heavyJob
  if (entry.json === undefined && targetEntry.json !== undefined) {
    entry.json = targetEntry.json
  }
  entry.intents ??= targetEntry.intents
  entry.replaces ??= targetEntry.replaces
  entry.npmScript ??= targetEntry.npmScript
}

function finalizeCatalogEntries(
  rootDir: string,
  rawEntries: readonly ScriptCatalogEntry[],
  readSource: (relPath: string) => string,
): ScriptCatalogEntry[] {
  const npmScriptMap = readPackageScriptMap(rootDir)
  const byPath = new Map<string, ScriptCatalogEntry>()
  for (const raw of rawEntries) {
    const npmScript = npmScriptMap.get(raw.path)
    const entry: ScriptCatalogEntry = npmScript
      ? { ...raw, npmScript }
      : { ...raw }
    byPath.set(entry.path, entry)
  }

  const wrapperTargets = new Map<
    string,
    { targetRelPath: string; starExport: boolean }
  >()
  const shadowedPaths = new Set<string>()
  for (const entry of byPath.values()) {
    if (entry.path.startsWith('.vowen/')) {
      continue
    }
    const wrapped = extractWrappedVowenTarget(
      entry.path,
      readSource(entry.path),
    )
    if (wrapped && existsSync(path.join(rootDir, wrapped.targetRelPath))) {
      wrapperTargets.set(entry.path, wrapped)
      shadowedPaths.add(wrapped.targetRelPath)
    }
  }

  const scripts: ScriptCatalogEntry[] = []
  for (const entry of byPath.values()) {
    if (shadowedPaths.has(entry.path)) {
      continue
    }
    const wrapped = wrapperTargets.get(entry.path)
    if (wrapped) {
      const targetEntry =
        byPath.get(wrapped.targetRelPath) ??
        inspectScriptFile(rootDir, wrapped.targetRelPath)
      const targetWithNpm = npmScriptMap.has(targetEntry.path)
        ? {
            ...targetEntry,
            npmScript:
              targetEntry.npmScript ?? npmScriptMap.get(targetEntry.path),
          }
        : targetEntry
      mergeWrappedEntry(entry, targetWithNpm, wrapped.starExport)
    }
    scripts.push(entry)
  }
  return scripts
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
      true,
      skipDirsForCatalogRoot(relRoot),
    )
  }
  return [...new Set(files)].toSorted()
}

function toCatalogEntry(
  relPath: string,
  rec: CachedScriptCatalogRecord,
): ScriptCatalogEntry {
  return {
    path: relPath,
    isCli: rec.isCli,
    describe: rec.describe,
    exports: rec.exports,
    ...(rec.help ? { help: rec.help } : {}),
    ...(rec.heavyJob ? { heavyJob: rec.heavyJob } : {}),
    ...(rec.json !== undefined ? { json: rec.json } : {}),
    ...(rec.intents !== undefined ? { intents: rec.intents } : {}),
    ...(rec.replaces !== undefined ? { replaces: rec.replaces } : {}),
  }
}

function toCachedRecord(entry: ScriptCatalogEntry): CachedScriptCatalogRecord {
  return {
    isCli: entry.isCli,
    describe: entry.describe,
    exports: entry.exports,
    ...(entry.help ? { help: entry.help } : {}),
    ...(entry.heavyJob ? { heavyJob: entry.heavyJob } : {}),
    ...(entry.json !== undefined ? { json: entry.json } : {}),
    ...(entry.intents !== undefined ? { intents: entry.intents } : {}),
    ...(entry.replaces !== undefined ? { replaces: entry.replaces } : {}),
  }
}

export function resolveDefaultCatalogRoots(rootDir: string): string[] {
  const roots = [
    'scripts',
    '.vowen/scripts',
    'packages/check/codify',
    'packages/check/coverage',
    'packages/check/repo',
  ]
  const packagesDir = path.join(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    try {
      for (const entry of readdirSync(packagesDir, {
        withFileTypes: true,
      }).toSorted((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) {
          continue
        }
        const scriptsDir = path.join(packagesDir, entry.name, 'scripts')
        if (existsSync(scriptsDir)) {
          roots.push(`packages/${entry.name}/scripts`)
        }
      }
    } catch {
      // Ignore unreadable packages directory.
    }
  }
  return roots
}

export function buildScriptCatalog(
  rootDir = REPO_ROOT,
  roots?: readonly string[],
): ScriptCatalog {
  const resolvedRoots = roots ?? resolveDefaultCatalogRoots(rootDir)
  const index = getActiveRepoFileIndex(rootDir)
  const files = collectCatalogFiles(rootDir, resolvedRoots)
  const useCache = !isCleanBlobCacheDisabled()
  const blobOids = useCache ? getGitBlobOids(rootDir) : undefined
  const dirtyFiles = blobOids ? getGitDirtyFiles(rootDir) : undefined
  const cache =
    blobOids && dirtyFiles
      ? (index?.scriptCatalogCache ?? loadScriptCatalogCache(rootDir))
      : undefined
  const rawScripts = cache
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
  const scripts = finalizeCatalogEntries(rootDir, rawScripts, relPath =>
    readTextCached(rootDir, relPath),
  )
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
  skipDirs: ReadonlySet<string> = DEFAULT_SKIP_DIRS,
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  const subdirs: Array<Promise<void>> = []
  for (const entry of entries) {
    const name = entry.name
    if (skipDirs.has(name)) {
      continue
    }
    const rel = relDir ? `${relDir}/${name}` : name
    if (entry.isDirectory()) {
      subdirs.push(
        walkCatalogDirAsync(path.join(currentDir, name), rel, out, skipDirs),
      )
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
      return walkCatalogDirAsync(
        abs,
        relRoot.replace(/\/+$/u, ''),
        files,
        skipDirsForCatalogRoot(relRoot),
      )
    }),
  )
  return [...new Set(files)].toSorted()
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

async function loadCatalogInputsAsync(
  rootDir: string,
  roots: readonly string[],
  useCache: boolean,
): Promise<{
  files: string[]
  blobOids?: ReadonlyMap<string, string>
  dirtyFiles?: ReadonlySet<string>
  preloadedCache?: ReturnType<typeof loadScriptCatalogCache>
}> {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const files = await collectCatalogFilesAsync(rootDir, roots)
    const blobOids = useCache ? getGitBlobOids(rootDir) : undefined
    const dirtyFiles = blobOids
      ? index.dirtyFiles !== undefined
        ? (index.dirtyFiles ?? undefined)
        : ((await prefetchGitDirtyFilesAsync(rootDir, roots)) ?? undefined)
      : undefined
    return {
      files,
      blobOids,
      dirtyFiles,
      preloadedCache: index.scriptCatalogCache,
    }
  }
  const [files, snap, dirty, preloadedCache] = await Promise.all([
    collectCatalogFilesAsync(rootDir, roots),
    useCache ? loadGitSnapshotAsync(rootDir) : Promise.resolve(null),
    useCache
      ? prefetchGitDirtyFilesAsync(rootDir, roots)
      : Promise.resolve(null),
    useCache
      ? loadScriptCatalogCacheAsync(rootDir)
      : Promise.resolve(undefined),
  ])
  return {
    files,
    blobOids: snap?.blobOids,
    dirtyFiles: dirty ?? undefined,
    preloadedCache,
  }
}

export async function buildScriptCatalogAsync(
  rootDir = REPO_ROOT,
  roots?: readonly string[],
  concurrency = 64,
): Promise<ScriptCatalog> {
  const resolvedRoots = roots ?? resolveDefaultCatalogRoots(rootDir)
  const index = getActiveRepoFileIndex(rootDir)
  const useCache = !isCleanBlobCacheDisabled()
  const { files, blobOids, dirtyFiles, preloadedCache } =
    await loadCatalogInputsAsync(rootDir, resolvedRoots, useCache)
  const cache =
    blobOids && dirtyFiles
      ? (preloadedCache ?? loadScriptCatalogCache(rootDir))
      : undefined
  const rawScripts: ScriptCatalogEntry[] = Array.from({ length: files.length })
  if (!cache) {
    await runBoundedAsync(files.length, concurrency, async i => {
      const relPath = files[i]!
      const source =
        index?.textCache.get(relPath) ??
        (await readFile(path.join(rootDir, relPath), 'utf8'))
      rawScripts[i] = inspectScriptSource(relPath, source)
    })
  } else {
    const pending: Array<{ i: number; relPath: string; oid?: string }> = []
    for (let i = 0, { length } = files; i < length; i += 1) {
      const relPath = files[i]!
      const oid = dirtyFiles!.has(relPath) ? undefined : blobOids!.get(relPath)
      const hit = oid ? cache.entries.get(oid) : undefined
      if (hit) {
        rawScripts[i] = toCatalogEntry(relPath, hit)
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
      rawScripts[item.i] = entry
      if (item.oid) {
        cache.entries.set(item.oid, toCachedRecord(entry))
        cache.dirty = true
      }
    })
    saveScriptCatalogCache(rootDir, cache)
  }
  const scripts = finalizeCatalogEntries(rootDir, rawScripts, relPath =>
    readTextCached(rootDir, relPath),
  )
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
    '// Auto-generated by packages/check/codify/catalog.mts — do not edit by hand.',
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

function scoreTermMatch(
  term: string,
  fields: {
    pathLower: string
    baseLower: string
    describeLower: string
    helpLower: string
    exportsLower: string
    npmLower: string
    intentsLower: string
  },
): number {
  let score = 0
  if (fields.npmLower.includes(term)) {
    score += 20
  }
  if (fields.intentsLower.includes(term)) {
    score += 16
  }
  if (fields.pathLower.includes(term)) {
    score += fields.baseLower.includes(term) ? 15 : 10
  }
  if (fields.describeLower.includes(term)) {
    score += 6
  }
  if (fields.helpLower.includes(term)) {
    score += 3
  }
  if (fields.exportsLower.includes(term)) {
    score += 1
  }
  return score
}

function scoreCatalogEntry(
  entry: ScriptCatalogEntry,
  terms: readonly string[],
): number {
  const pathLower = entry.path.toLowerCase()
  const fields = {
    pathLower,
    baseLower: path.basename(pathLower),
    describeLower: (entry.describe ?? '').toLowerCase(),
    helpLower: (entry.help ?? '').toLowerCase(),
    exportsLower: (entry.exports ?? []).join(' ').toLowerCase(),
    npmLower: (entry.npmScript ?? '').toLowerCase(),
    intentsLower: [...(entry.intents ?? []), ...(entry.replaces ?? [])]
      .join(' ')
      .toLowerCase(),
  }
  let termScore = 0
  for (const term of terms) {
    termScore += scoreTermMatch(term, fields)
  }
  return termScore > 0 ? (entry.isCli ? 100 : 0) + termScore : 0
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
  const scored: Array<{ entry: ScriptCatalogEntry; score: number }> = []
  for (const entry of catalog.scripts) {
    const score = scoreCatalogEntry(entry, terms)
    if (score > 0) {
      scored.push({ entry, score })
    }
  }
  return scored
    .toSorted(
      (a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path),
    )
    .map(item => item.entry)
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
        `No scripts matched "${findQuery}". Scaffold one with: node packages/check/codify/scaffold.mts <name>`,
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
        `Script catalog is stale: ${outRel}. Refresh with: node packages/check/codify/catalog.mts --write`,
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
  help: 'Usage: node packages/check/codify/catalog.mts [--write|--check|--dts|--json|--find <query>|--out <path>]',
  json: 'native',
  intents: [
    'build script catalog',
    'generate script catalog',
    'find script in catalog',
  ],
  replaces: ['list scripts', 'find scripts'],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCatalogCli, meta)
}
