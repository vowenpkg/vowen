/* eslint-disable no-shadow -- nested cached-length for-loops */
// Nested cached-length for-loops intentionally reuse `i`/`length` names for the
// vowen-wide cached-loop idiom; renaming would diverge from the codebase
// pattern.
/**
 * @file The MIRROR test resolver for the vowen test runner
 *   (.vowen/scripts/test.mts): given a staged/changed source file, find the
 *   test files that mirror it — bare basename tests, shard tests that import
 *   it, check-by-name tests, and any direct-importer test. Never uses `vitest
 *   related`; stays bounded to `test/` trees. Indexed once per repo so a staged
 *   run resolving many sources is O(tests + sources), not O(tests × sources).
 */

import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '../globs/match.mts'
import { normalizePath } from '../paths/normalize.mts'

import {
  firstPartyImports,
  isCheckByName,
} from '../check/tests-are-mirror-named.mts'
import { gitFiles } from './git-files.mts'

// The test-file glob patterns, one pattern each for .mts/.ts/.mjs/.cjs/.js/.tsx/.jsx.
export const TEST_EXTENSIONS = '{mts,ts,mjs,cjs,js,tsx,jsx}'

// A path that IS a test file, vitest's default test-file shape.
export function isTestFile(filePath: string): boolean {
  return /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(filePath)
}

/**
 * A property/fuzz harness of any tier. Matches the SHAPE `*.fuzz.*` — the same
 * rule `fuzz-tiers-are-covered` uses — so it covers the vitest form
 * (`*.fuzz.test.mts`) and the vitiate form (`*.fuzz.mts`) without listing
 * extensions that could drift apart.
 *
 * These never gate a commit. The randomized tiers cannot: vitiate is budgeted
 * by wall-clock, so what it reaches depends on how loaded the machine is, and a
 * red commit nobody can reproduce is worse than no signal. The deterministic
 * tier is reproducible but too slow to be worth it — the seeded parity harness
 * ran 5-20s against a 10s pre-commit budget, so the hook killed it and printed
 * GATE INCOMPLETE, which is a gate in name only. The weekly fuzz workflow runs
 * every tier at full budget instead.
 */
export function isFuzzFile(filePath: string): boolean {
  return /\.fuzz\./.test(path.basename(filePath))
}

// The mirror test(s) of a SOURCE file, found by the MIRROR resolver (not by
// vitest related). The finder receives the repo-relative source path and returns
// the repo-relative test paths that mirror it. `finder` is injected so the
// resolver is unit-tested without a filesystem.
export function mirrorTestsFor(
  sourcePath: string,
  finder: (sourcePath: string) => readonly string[],
): string[] {
  if (!sourcePath) {
    return []
  }
  return [...finder(sourcePath)]
}

// Build the NARROWED staged test set: staged test files run directly, plus each
// staged source file's mirror test(s) from the MIRROR resolver. Untracked paths
// are dropped so a foreign, mid-write test another live actor hasn't committed
// can't gate this commit. Pure (inputs + finder injected) so the scope rule is
// unit-tested without spawning vitest or touching the filesystem.
export function buildStagedTestFiles(
  stagedFiles: readonly string[],
  untrackedFiles: readonly string[],
  finder: (sourcePath: string) => readonly string[],
): string[] {
  const untracked = new Set(untrackedFiles)
  const out = new Set<string>()
  for (const f of stagedFiles) {
    if (isTestFile(f)) {
      out.add(f)
      continue
    }
    for (const t of mirrorTestsFor(f, finder)) {
      out.add(t)
    }
  }
  for (const u of untracked) {
    out.delete(u)
  }
  // Keep fuzz harnesses out of the staged mirror lane.
  return [...out].filter(f => !isFuzzFile(f))
}

interface MirrorTestIndex {
  readonly importersBySource: ReadonlyMap<string, readonly string[]>
  readonly testFiles: readonly string[]
}

interface CachedTestImportsEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly imports: readonly string[]
}

const MIRROR_INDEX_CACHE_REL = '.cache/vowen/mirror-test-index.json'
const MIRROR_INDEX_CACHE_VERSION = 1

function isMirrorCacheEnabled(hasGitTracking: boolean): boolean {
  return (
    hasGitTracking &&
    process.env.VOWEN_NO_CACHE !== '1' &&
    process.env.VOWEN_NO_CACHE !== 'true'
  )
}

function parseCachedTestImportsEntry(
  entry: unknown,
): CachedTestImportsEntry | undefined {
  if (!entry || typeof entry !== 'object') {
    return undefined
  }
  const mtimeMs: unknown = Reflect.get(entry, 'mtimeMs')
  const size: unknown = Reflect.get(entry, 'size')
  const imports: unknown = Reflect.get(entry, 'imports')
  if (
    typeof mtimeMs !== 'number' ||
    typeof size !== 'number' ||
    !Array.isArray(imports)
  ) {
    return undefined
  }
  return {
    mtimeMs,
    size,
    imports: imports.filter((item): item is string => typeof item === 'string'),
  }
}

function loadMirrorDiskCache(
  resolvedRoot: string,
): Map<string, CachedTestImportsEntry> {
  const map = new Map<string, CachedTestImportsEntry>()
  try {
    const raw = readFileSync(
      path.join(resolvedRoot, MIRROR_INDEX_CACHE_REL),
      'utf8',
    )
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return map
    }
    const version: unknown = Reflect.get(parsed, 'version')
    const files: unknown = Reflect.get(parsed, 'files')
    if (
      version !== MIRROR_INDEX_CACHE_VERSION ||
      !files ||
      typeof files !== 'object'
    ) {
      return map
    }
    for (const [rel, rawEntry] of Object.entries(
      files as Record<string, unknown>,
    )) {
      const entry = parseCachedTestImportsEntry(rawEntry)
      if (entry) {
        map.set(rel, entry)
      }
    }
  } catch {}
  return map
}

function saveMirrorDiskCache(
  resolvedRoot: string,
  entries: ReadonlyMap<string, CachedTestImportsEntry>,
): void {
  const target = path.join(resolvedRoot, MIRROR_INDEX_CACHE_REL)
  const temp = `${target}.${process.pid}.tmp`
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    const files: Record<string, CachedTestImportsEntry> = {}
    for (const [rel, entry] of entries) {
      files[rel] = entry
    }
    writeFileSync(
      temp,
      JSON.stringify({ version: MIRROR_INDEX_CACHE_VERSION, files }),
      'utf8',
    )
    renameSync(temp, target)
  } catch {}
}

// A staged run may resolve mirrors for many source files. Index each repo's
// test tree once so that cost is O(tests + sources), not O(tests × sources).
const mirrorTestIndexCache = new Map<string, MirrorTestIndex>()

function discoverTestFiles(
  resolvedRoot: string,
  tracked: readonly string[],
): string[] {
  // Git is the fast and exact index for a real checkout: it omits ignored
  // output and submodule contents. A non-git fixture falls back to the glob.
  if (tracked.length) {
    return tracked.filter(
      file => /(?:^|\/)test\//.test(normalizePath(file)) && isTestFile(file),
    )
  }
  return globSync(
    [
      `**/test/**/*.test.${TEST_EXTENSIONS}`,
      `**/test/**/*.spec.${TEST_EXTENSIONS}`,
    ],
    {
      cwd: resolvedRoot,
      absolute: false,
      ignore: ['**/node_modules/**'],
    },
  )
}

function readImportsWithDiskCache(
  resolvedRoot: string,
  rel: string,
  diskCache: ReadonlyMap<string, CachedTestImportsEntry>,
  nextDiskCache: Map<string, CachedTestImportsEntry>,
): { imports: readonly string[]; dirty: boolean } | undefined {
  const abs = path.join(resolvedRoot, rel)
  let st: { mtimeMs: number; size: number }
  try {
    st = statSync(abs)
  } catch {
    return undefined
  }
  const hit = diskCache.get(rel)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    nextDiskCache.set(rel, hit)
    return { imports: hit.imports, dirty: false }
  }
  let content = ''
  try {
    content = readFileSync(abs, 'utf8')
  } catch {
    return undefined
  }
  const imports = firstPartyImports(content, path.dirname(abs), resolvedRoot)
  nextDiskCache.set(rel, { mtimeMs: st.mtimeMs, size: st.size, imports })
  return { imports, dirty: true }
}

function readImportsUncached(
  resolvedRoot: string,
  rel: string,
): readonly string[] | undefined {
  const abs = path.join(resolvedRoot, rel)
  try {
    const content = readFileSync(abs, 'utf8')
    return firstPartyImports(content, path.dirname(abs), resolvedRoot)
  } catch {
    return undefined
  }
}

function recordTestImporters(
  importersBySource: Map<string, string[]>,
  rel: string,
  imports: readonly string[],
): void {
  for (let j = 0, { length } = imports; j < length; j += 1) {
    const source = imports[j]!
    const importers = importersBySource.get(source)
    if (importers) {
      importers.push(rel)
    } else {
      importersBySource.set(source, [rel])
    }
  }
}

function mirrorTestIndex(root: string): MirrorTestIndex {
  const resolvedRoot = path.resolve(root)
  const cached = mirrorTestIndexCache.get(resolvedRoot)
  if (cached) {
    return cached
  }
  const tracked = gitFiles(['ls-files'], resolvedRoot)
  const testFiles = discoverTestFiles(resolvedRoot, tracked)
  const useDiskCache = isMirrorCacheEnabled(tracked.length > 0)
  const diskCache = useDiskCache ? loadMirrorDiskCache(resolvedRoot) : undefined
  const nextDiskCache = useDiskCache
    ? new Map<string, CachedTestImportsEntry>()
    : undefined
  let diskCacheDirty = false
  const importersBySource = new Map<string, string[]>()
  for (let i = 0, { length } = testFiles; i < length; i += 1) {
    const rel = testFiles[i]!
    if (diskCache && nextDiskCache) {
      const resolved = readImportsWithDiskCache(
        resolvedRoot,
        rel,
        diskCache,
        nextDiskCache,
      )
      if (!resolved) {
        continue
      }
      if (resolved.dirty) {
        diskCacheDirty = true
      }
      recordTestImporters(importersBySource, rel, resolved.imports)
      continue
    }
    const imports = readImportsUncached(resolvedRoot, rel)
    if (imports) {
      recordTestImporters(importersBySource, rel, imports)
    }
  }
  if (
    nextDiskCache &&
    (diskCacheDirty || nextDiskCache.size !== diskCache!.size)
  ) {
    saveMirrorDiskCache(resolvedRoot, nextDiskCache)
  }
  const index = { importersBySource, testFiles }
  mirrorTestIndexCache.set(resolvedRoot, index)
  return index
}

// Find a source file's mirror test files by the MIRROR resolver:
//   (1) `**/test/**/<base>.test.*` — bare basename match
//   (2) direct importers named `**/test/**/<base>-*.test.*` — shard tests
//       (e.g. cover-thresholds for cover/run.mts); requiring the import prevents a
//       generic source such as test.mts from claiming unrelated test-* specs
//   (3) `**/test/**/check-<base>.test.*` — check-by-name tests, only when
//       a `scripts/.../check/<base>.mts` enforcer exists (isCheckByName)
//   (4) any test file under a `test/` tree whose first-party imports include this
//       source (direct importers — the accurate catch for not-yet-renamed tests)
//
// Never uses `vitest related`; stays bounded to test/ trees only. `**/`-anchored
// (not root-anchored `test/**`) so a monorepo's nested `packages/<name>/test/`
// mirrors resolve the same as a single-package repo's root `test/` — the same
// fix as the vitest config's `include` (see .config/repo/vitest.config.mts).
export function findMirrorTests(sourcePath: string, root: string): string[] {
  const base = path.basename(sourcePath).replace(/\.[cm]?[jt]sx?$/, '')
  if (!base) {
    return []
  }
  const out = new Set<string>()
  const index = mirrorTestIndex(root)
  const checkBase = `check-${base}`
  const acceptsCheckName = isCheckByName(checkBase, root)
  const importers = index.importersBySource.get(sourcePath) ?? []
  const importerSet = new Set(importers)
  for (let i = 0, { length } = index.testFiles; i < length; i += 1) {
    const rel = index.testFiles[i]!
    if (!/\.test\.[cm]?[jt]sx?$/.test(rel)) {
      continue
    }
    const testBase = path.basename(rel).replace(/\.test\.[cm]?[jt]sx?$/, '')
    if (
      testBase === base ||
      (testBase.startsWith(`${base}-`) && importerSet.has(rel)) ||
      (acceptsCheckName && testBase === checkBase)
    ) {
      out.add(rel)
    }
  }
  for (let i = 0, { length } = importers; i < length; i += 1) {
    out.add(importers[i]!)
  }
  return [...out].toSorted()
}
