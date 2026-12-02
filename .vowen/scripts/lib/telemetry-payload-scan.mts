/**
 * @file Byte / value-shape arm of the vowen telemetry scan. The name arm in
 *   lib/telemetry-scan.mts matches package NAMES in a lockfile, so it is blind
 *   to a dependency that inlines its analytics client into its own shipped
 *   bundle: nothing named posthog/segment/sentry ever reaches the lockfile,
 *   and the gate reports green. This arm reads the installed payloads instead
 *   of their names and matches the value shapes a bundler cannot erase. The
 *   shapes themselves live in lib/telemetry-payload-shapes.mts.
 *   The live profile that motivated it: a config-loading CLI declares
 *   `"dependencies": {}`, bundles its whole runtime into `dist/` with
 *   treeshaking, hardcodes a `phc_` PostHog project key next to a vendor-proxy
 *   ingest host, and posts a usage event per invocation from a hand-rolled
 *   `fetch()`. No analytics package name appears in any lockfile, so the name
 *   arm passes it clean. The bundle still has to carry the literal host and
 *   the literal key, which is what this arm reads.
 *   Both arms run. The name arm stays the cheap first line, since it catches
 *   an SDK that ships un-bundled and names the offending package precisely,
 *   and this arm catches the residue it structurally cannot see.
 *   NO PACKAGE PRE-FILTER, ON PURPOSE. The obvious cheap path is to deep-scan
 *   only packages matching the profile above: few or no declared runtime
 *   dependencies plus a bundled output directory. Measured on the vowen
 *   tree of 407 installed packages and 989 MiB of node_modules, that filter
 *   selects 194 of 407 packages but drops only 196 of 5,072 files and 3 of
 *   101 MiB, because the vowen's byte weight already sits in low-dep bundled
 *   packages — and the per-package manifest reads the filter needs cost MORE
 *   than the reads they avoid, 2.85s filtered against 2.50s unfiltered. It
 *   also opens a real blind spot, since a package with many declared
 *   dependencies that ALSO bundles an analytics client would be skipped to
 *   save 3% of the bytes. So the cost control here is per-file rather than
 *   per-package: a bundle-directory allowlist, a size cap that skips and
 *   counts oversized blobs, a streaming read that keeps peak memory flat, and
 *   the single combined screen regex in the shapes module that lets a chunk
 *   matching nothing cost one regex pass instead of 28. That screen is where
 *   the real saving is: it took a 101 MiB / 5,071-file scan of this tree from
 *   5.6s to 1.2s warm, 2.6s cold, with an identical finding set.
 */

import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { resolvePnpmVirtualStoreDir } from '../paths.mts'
import {
  REVIEWED_TELEMETRY_PAYLOADS,
  TELEMETRY_PAYLOAD_SHAPES,
  scanTextForTelemetryShapes,
  telemetryPayloadBaselineKey,
} from './telemetry-payload-shapes.mts'

import type {
  TelemetryShape,
  TelemetryShapeHit,
} from './telemetry-payload-shapes.mts'

/**
 * One matched shape, located to the package and file that carried it.
 */
export interface TelemetryPayloadFinding {
  readonly baselineKey: string
  readonly file: string
  readonly kind: 'host' | 'key'
  readonly packageName: string
  readonly packageVersion: string
  readonly redacted: string
  readonly shapeId: string
  readonly vendor: string
}

/**
 * What a payload scan actually READ, so a run that opened nothing is visible
 * as a vacuous scan instead of a green.
 */
export interface TelemetryPayloadScanResult {
  readonly bytesScanned: number
  readonly elapsedMs: number
  readonly filesScanned: number
  readonly filesSkippedTooLarge: number
  readonly findings: readonly TelemetryPayloadFinding[]
  readonly installed: boolean
  readonly packagesScanned: number
  readonly packagesTruncated: number
  readonly storeDir: string
}

// Output directories a bundled payload ships in. A package's un-bundled source
// tree is not scanned: if it imports an analytics SDK un-bundled, the SDK is a
// real dependency and the NAME arm already names it.
const BUNDLE_DIR_NAMES: readonly string[] = [
  'bundle',
  'build',
  'cjs',
  'dist',
  'esm',
  'lib',
  'out',
]

const BUNDLE_DIR_NAME_SET: ReadonlySet<string> = new Set(BUNDLE_DIR_NAMES)

// Chunk size for the streaming read. One MiB keeps peak memory flat across a
// multi-megabyte bundle. Reused across synchronous file scans so scanning
// thousands of small bundles does not allocate gigabytes of temporary buffers.
const CHUNK_BYTES = 1024 * 1024
const SHARED_CHUNK_BUF = Buffer.allocUnsafe(CHUNK_BYTES)

const PAYLOAD_CACHE_REL = '.cache/vowen/telemetry-payload-scan.json'
const PAYLOAD_CACHE_VERSION = 1

const SHAPE_BY_ID: ReadonlyMap<string, TelemetryShape> = new Map(
  TELEMETRY_PAYLOAD_SHAPES.map(shape => [shape.id, shape]),
)

const TELEMETRY_SHAPES_FINGERPRINT = createHash('sha256')
  .update(
    TELEMETRY_PAYLOAD_SHAPES.map(
      s => `${s.id}:${s.kind}:${s.vendor}:${s.pattern.source}`,
    ).join('\n'),
  )
  .digest('hex')
  .slice(0, 16)

interface CachedPayloadHit {
  readonly display: string
  readonly shapeId: string
}

interface CachedPayloadFileEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly hits: readonly CachedPayloadHit[]
}

function isPayloadCacheEnabled(repoRoot: string): boolean {
  return (
    process.env.VOWEN_NO_CACHE !== '1' &&
    process.env.VOWEN_NO_CACHE !== 'true' &&
    existsSync(path.join(repoRoot, '.git'))
  )
}

function parseCachedPayloadHits(
  rawHits: unknown,
): readonly CachedPayloadHit[] | undefined {
  if (!Array.isArray(rawHits)) {
    return undefined
  }
  const hits: CachedPayloadHit[] = []
  for (let i = 0, { length } = rawHits; i < length; i += 1) {
    const item: unknown = rawHits[i]
    if (!item || typeof item !== 'object') {
      return undefined
    }
    const display: unknown = Reflect.get(item, 'display')
    const shapeId: unknown = Reflect.get(item, 'shapeId')
    if (
      typeof display !== 'string' ||
      typeof shapeId !== 'string' ||
      !SHAPE_BY_ID.has(shapeId)
    ) {
      return undefined
    }
    hits.push({ display, shapeId })
  }
  return hits
}

function parseCachedPayloadEntry(
  rawEntry: unknown,
): CachedPayloadFileEntry | undefined {
  if (!rawEntry || typeof rawEntry !== 'object') {
    return undefined
  }
  const mtimeMs: unknown = Reflect.get(rawEntry, 'mtimeMs')
  const size: unknown = Reflect.get(rawEntry, 'size')
  const hits = parseCachedPayloadHits(Reflect.get(rawEntry, 'hits'))
  if (typeof mtimeMs !== 'number' || typeof size !== 'number' || !hits) {
    return undefined
  }
  return { mtimeMs, size, hits }
}

function loadPayloadDiskCache(
  repoRoot: string,
): Map<string, CachedPayloadFileEntry> {
  const map = new Map<string, CachedPayloadFileEntry>()
  try {
    const raw = readFileSync(path.join(repoRoot, PAYLOAD_CACHE_REL), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return map
    }
    if (
      Reflect.get(parsed, 'version') !== PAYLOAD_CACHE_VERSION ||
      Reflect.get(parsed, 'shapes') !== TELEMETRY_SHAPES_FINGERPRINT
    ) {
      return map
    }
    const files: unknown = Reflect.get(parsed, 'files')
    if (!files || typeof files !== 'object') {
      return map
    }
    for (const [key, rawEntry] of Object.entries(
      files as Record<string, unknown>,
    )) {
      const entry = parseCachedPayloadEntry(rawEntry)
      if (entry) {
        map.set(key, entry)
      }
    }
  } catch {}
  return map
}

function savePayloadDiskCache(
  repoRoot: string,
  entries: ReadonlyMap<string, CachedPayloadFileEntry>,
): void {
  const target = path.join(repoRoot, PAYLOAD_CACHE_REL)
  const temp = `${target}.${process.pid}.tmp`
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    const files: Record<string, CachedPayloadFileEntry> = {}
    for (const [key, entry] of entries) {
      files[key] = entry
    }
    writeFileSync(
      temp,
      JSON.stringify({
        version: PAYLOAD_CACHE_VERSION,
        shapes: TELEMETRY_SHAPES_FINGERPRINT,
        files,
      }),
      'utf8',
    )
    renameSync(temp, target)
  } catch {}
}

// Bytes of each chunk re-tested with the next one, so a match straddling a
// chunk boundary is still found. Comfortably longer than the longest run any
// shape can match.
const CHUNK_OVERLAP_BYTES = 512

const SCANNED_EXTENSIONS: ReadonlySet<string> = new Set(['.cjs', '.js', '.mjs'])

// Defensive cap so one pathological package cannot dominate the scan. Set
// well above any real package: the widest in the vowen tree ships 682
// bundle files, and a cap that silently truncated a large lib would be the
// silent hole this scanner exists to close. Truncation is counted and
// reported, never quiet.
const MAX_FILES_PER_PACKAGE = 3000

// Bundle trees are shallow. Four levels reaches `dist/src/third_party/x.js`
// without walking a package's whole nested output.
const MAX_SCAN_DEPTH = 4

// Files past this are wasm blobs, JS with an inlined source map, and vendored
// data dumps. Skipped and COUNTED, so the cap shows up in the gate output
// rather than becoming a silent hole.
const MAX_SCAN_FILE_BYTES = 8 * 1024 * 1024

function collectBundleFiles(
  dir: string,
  depth: number,
  out: string[],
): string[] {
  if (depth > MAX_SCAN_DEPTH || out.length >= MAX_FILES_PER_PACKAGE) {
    return out
  }
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    if (out.length >= MAX_FILES_PER_PACKAGE) {
      break
    }
    const entry = entries[i]!
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectBundleFiles(full, depth + 1, out)
      continue
    }
    if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full)
    }
  }
  return out
}

// How deep the graph walk looks for a `node_modules` root, and the directories
// it never descends into.
const MAX_GRAPH_ROOT_DEPTH = 6
const SKIPPED_ROOT_DIRS = new Set(['.git', 'coverage', 'dist', 'out', 'target'])

// Every installed package directory in a REPO-LOCAL pnpm virtual store,
// scope-aware. Complete under pnpm's default layout and empty under a global
// virtual store, which is why it is one half of a union rather than the whole
// answer — see `listInstalledPackageDirs`.
function listStorePackageDirs(storeDir: string): string[] {
  const out: string[] = []
  let storeEntries
  try {
    storeEntries = readdirSync(storeDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (let i = 0, { length } = storeEntries; i < length; i += 1) {
    const storeEntry = storeEntries[i]!
    if (!storeEntry.isDirectory() || storeEntry.name === 'node_modules') {
      continue
    }
    const base = path.join(storeDir, storeEntry.name, 'node_modules')
    let inner
    try {
      inner = readdirSync(base, { withFileTypes: true })
    } catch {
      continue
    }
    for (let j = 0, innerLength = inner.length; j < innerLength; j += 1) {
      const dirent = inner[j]!
      if (!dirent.isDirectory()) {
        continue
      }
      if (!dirent.name.startsWith('@')) {
        out.push(path.join(base, dirent.name))
        continue
      }
      const scopeDir = path.join(base, dirent.name)
      let scoped
      try {
        scoped = readdirSync(scopeDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (let k = 0, scopedLength = scoped.length; k < scopedLength; k += 1) {
        const scopedEntry = scoped[k]!
        if (scopedEntry.isDirectory()) {
          out.push(path.join(scopeDir, scopedEntry.name))
        }
      }
    }
  }
  return out
}

// `name` + `version` from an installed manifest, or undefined when the
// directory carries no readable package.json.
function readInstalledManifest(
  pkgDir: string,
): { name: string; version: string } | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') {
    return undefined
  }
  const record = parsed as Record<string, unknown>
  const name = typeof record['name'] === 'string' ? record['name'] : ''
  if (!name) {
    return undefined
  }
  return {
    name,
    version: typeof record['version'] === 'string' ? record['version'] : '',
  }
}

/**
 * Stream one payload file and return the shapes it carries. Read in fixed
 * chunks with an overlap tail so peak memory stays flat on a multi-megabyte
 * bundle and a match straddling a chunk boundary is still found. Decoded
 * latin1: every shape is ASCII, and latin1 cannot corrupt a match by splitting
 * a multi-byte sequence across chunks the way utf8 can.
 */
export function scanPayloadFileForTelemetryShapes(
  filePath: string,
  fileSize: number,
): TelemetryShapeHit[] {
  let fd: number
  try {
    fd = openSync(filePath, 'r')
  } catch {
    return []
  }
  try {
    if (fileSize <= CHUNK_BYTES) {
      const read = readSync(fd, SHARED_CHUNK_BUF, 0, CHUNK_BYTES, 0)
      if (read <= 0) {
        return []
      }
      return scanTextForTelemetryShapes(
        SHARED_CHUNK_BUF.toString('latin1', 0, read),
      )
    }
    const found = new Map<string, TelemetryShapeHit>()
    let tail = ''
    let pos = 0
    while (pos < fileSize) {
      const read = readSync(fd, SHARED_CHUNK_BUF, 0, CHUNK_BYTES, pos)
      if (read <= 0) {
        break
      }
      pos += read
      const text = tail + SHARED_CHUNK_BUF.toString('latin1', 0, read)
      const hits = scanTextForTelemetryShapes(text)
      for (let i = 0, { length } = hits; i < length; i += 1) {
        const hit = hits[i]!
        if (!found.has(hit.shape.id)) {
          found.set(hit.shape.id, hit)
        }
      }
      tail = text.slice(-CHUNK_OVERLAP_BYTES)
    }
    return [...found.values()]
  } finally {
    closeSync(fd)
  }
}

/**
 * Scan every installed dependency payload under a repo's pnpm virtual store
 * and return the shapes found, alongside the cost the scan paid to find them.
 *
 * `installed: false` means the store is absent, which is what a checkout with
 * no install looks like. That is an explicit SKIP for the caller to report,
 * never a pass, because the arm measured nothing.
 */
// Every installed package directory reachable by walking node_modules and
// following symlinks, scope-aware.
//
// INVARIANTS, both learned the hard way:
//   * Never list the GLOBAL virtual store. It is shared machine-wide, so the
//     scan would report packages this repo never installs.
//   * Start from EVERY `node_modules` in the repo, not just the root. A
//     workspace member's dependencies live in its own, and missing that lost 4
//     real packages when this was first written.
// Store layouts: docs/vowen/agents.md/telemetry-lockdown.md
function listGraphPackageDirs(repoRoot: string): string[] {
  const out: string[] = []
  // Keyed by real path — under either layout most packages are reached many
  // times. Doubles as the cycle guard.
  const seen = new Set<string>()
  const seenDirs = new Set<string>()
  const queue: string[] = []
  const enqueueDir = (dir: string): void => {
    if (!seenDirs.has(dir)) {
      seenDirs.add(dir)
      queue.push(dir)
    }
  }
  // Bounded discovery: never descends INTO a node_modules, so this walks the
  // repo's own tree rather than its dependencies'.
  const findRoots = (dir: string, depth: number): void => {
    if (depth > MAX_GRAPH_ROOT_DEPTH) {
      return
    }
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      if (!entry.isDirectory()) {
        continue
      }
      const { name } = entry
      if (name === 'node_modules') {
        enqueueDir(path.join(dir, name))
        continue
      }
      if (SKIPPED_ROOT_DIRS.has(name)) {
        continue
      }
      findRoots(path.join(dir, name), depth + 1)
    }
  }
  // `scoped` says the dir is a scoped package (`@scope/name`), so the parent
  // walk climbs one extra level past the `@scope` dir. Named rather than
  // positional: `enqueuePackage(dir, true)` says nothing at the call site.
  const enqueuePackage = (
    pkgDir: string,
    config: { scoped: boolean },
  ): void => {
    const { scoped } = config
    let real
    try {
      real = realpathSync(pkgDir)
    } catch {
      return
    }
    if (seen.has(real)) {
      return
    }
    seen.add(real)
    out.push(real)
    // Nested layout (npm-style, or an injected dependency): deps sit INSIDE.
    enqueueDir(path.join(real, 'node_modules'))
    // pnpm's isolated layout: deps are SIBLINGS in the `node_modules` holding
    // the package. Walking only "inside" found 50 of 427 packages.
    enqueueDir(scoped ? path.dirname(path.dirname(real)) : path.dirname(real))
  }
  findRoots(repoRoot, 0)
  while (queue.length) {
    const dir = queue.pop()!
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      const { name } = entry
      // `.pnpm`, `.bin` and friends are bookkeeping, not packages.
      if (name.startsWith('.')) {
        continue
      }
      // A package directory is usually a SYMLINK under pnpm, so testing
      // `isDirectory()` alone would skip nearly everything.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue
      }
      const full = path.join(dir, name)
      if (!name.startsWith('@')) {
        enqueuePackage(full, { scoped: false })
        continue
      }
      let scoped
      try {
        scoped = readdirSync(full, { withFileTypes: true })
      } catch {
        continue
      }
      for (let j = 0, scopedLength = scoped.length; j < scopedLength; j += 1) {
        const scopedEntry = scoped[j]!
        if (scopedEntry.isDirectory() || scopedEntry.isSymbolicLink()) {
          enqueuePackage(path.join(full, scopedEntry.name), { scoped: true })
        }
      }
    }
  }
  return out
}

// The UNION of both enumerations, deduped by real path.
//
// A union rather than a choice, because for a security scan the property that
// matters most is that coverage never silently shrinks. Measured on the
// vowen: store-only 427, graph-only 427, union 427, and under a global
// virtual store store-only drops to 0 while the graph walk still finds
// everything. Whichever layout a repo uses, one half carries the scan and the
// other adds nothing.
function listInstalledPackageDirs(
  repoRoot: string,
  storeDir: string,
): string[] {
  const graphDirs = listGraphPackageDirs(repoRoot)
  const seen = new Set<string>(graphDirs)
  const out: string[] = [...graphDirs]
  const storeDirs = listStorePackageDirs(storeDir)
  for (let i = 0, { length } = storeDirs; i < length; i += 1) {
    const dir = storeDirs[i]!
    if (seen.has(dir)) {
      continue
    }
    let real
    try {
      real = realpathSync(dir)
    } catch {
      continue
    }
    if (seen.has(real)) {
      continue
    }
    seen.add(real)
    out.push(real)
  }
  return out
}

function collectPackageBundleFiles(pkgDir: string): string[] {
  const files: string[] = []
  let entries
  try {
    entries = readdirSync(pkgDir, { withFileTypes: true })
  } catch {
    return files
  }
  const presentDirs = new Set<string>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (!BUNDLE_DIR_NAME_SET.has(entry.name)) {
      continue
    }
    if (entry.isDirectory()) {
      presentDirs.add(entry.name)
    } else if (entry.isSymbolicLink()) {
      try {
        if (statSync(path.join(pkgDir, entry.name)).isDirectory()) {
          presentDirs.add(entry.name)
        }
      } catch {}
    }
  }
  for (let i = 0, { length } = BUNDLE_DIR_NAMES; i < length; i += 1) {
    const name = BUNDLE_DIR_NAMES[i]!
    if (presentDirs.has(name)) {
      collectBundleFiles(path.join(pkgDir, name), 0, files)
    }
  }
  return files
}

function hydrateCachedHits(
  cachedHits: readonly CachedPayloadHit[],
): TelemetryShapeHit[] {
  const out: TelemetryShapeHit[] = []
  for (let i = 0, { length } = cachedHits; i < length; i += 1) {
    const item = cachedHits[i]!
    const shape = SHAPE_BY_ID.get(item.shapeId)
    if (shape) {
      out.push({ display: item.display, shape })
    }
  }
  return out
}

function scanPayloadFileCached(
  filePath: string,
  size: number,
  mtimeMs: number,
  diskCache: ReadonlyMap<string, CachedPayloadFileEntry> | undefined,
  nextDiskCache: Map<string, CachedPayloadFileEntry> | undefined,
): { hits: TelemetryShapeHit[]; dirty: boolean } {
  if (diskCache && nextDiskCache) {
    const hit = diskCache.get(filePath)
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
      nextDiskCache.set(filePath, hit)
      return { hits: hydrateCachedHits(hit.hits), dirty: false }
    }
    const hits = scanPayloadFileForTelemetryShapes(filePath, size)
    nextDiskCache.set(filePath, {
      mtimeMs,
      size,
      hits: hits.map(h => ({ display: h.display, shapeId: h.shape.id })),
    })
    return { hits, dirty: true }
  }
  return {
    hits: scanPayloadFileForTelemetryShapes(filePath, size),
    dirty: false,
  }
}

function recordPackageHits(
  repoRoot: string,
  manifest: { name: string; version: string },
  filePath: string,
  hits: readonly TelemetryShapeHit[],
  seen: Set<string>,
  findings: TelemetryPayloadFinding[],
): void {
  for (let i = 0, { length } = hits; i < length; i += 1) {
    const hit = hits[i]!
    if (seen.has(hit.shape.id)) {
      continue
    }
    seen.add(hit.shape.id)
    findings.push({
      baselineKey: telemetryPayloadBaselineKey(manifest.name, hit.shape.id),
      file: path.relative(repoRoot, filePath),
      kind: hit.shape.kind,
      packageName: manifest.name,
      packageVersion: manifest.version,
      redacted: hit.display,
      shapeId: hit.shape.id,
      vendor: hit.shape.vendor,
    })
  }
}

export function scanInstalledTelemetryPayloads(
  repoRoot: string,
): TelemetryPayloadScanResult {
  const startedAt = Date.now()
  const storeDir = resolvePnpmVirtualStoreDir(repoRoot)
  // `node_modules` is the presence signal, not the virtual store: under a
  // global virtual store the repo-local `.pnpm` is absent or near-empty even
  // when every dependency is installed, so gating on it reported "not
  // installed" for a fully installed repo.
  if (!existsSync(path.join(repoRoot, 'node_modules'))) {
    return {
      bytesScanned: 0,
      elapsedMs: Date.now() - startedAt,
      filesScanned: 0,
      filesSkippedTooLarge: 0,
      findings: [],
      installed: false,
      packagesScanned: 0,
      packagesTruncated: 0,
      storeDir,
    }
  }
  const findings: TelemetryPayloadFinding[] = []
  const pkgDirs = listInstalledPackageDirs(repoRoot, storeDir)
  const useDiskCache = isPayloadCacheEnabled(repoRoot)
  const diskCache = useDiskCache ? loadPayloadDiskCache(repoRoot) : undefined
  const nextDiskCache = useDiskCache
    ? new Map<string, CachedPayloadFileEntry>()
    : undefined
  let diskCacheDirty = false
  let bytesScanned = 0
  let filesScanned = 0
  let filesSkippedTooLarge = 0
  let packagesScanned = 0
  let packagesTruncated = 0
  for (let i = 0, { length } = pkgDirs; i < length; i += 1) {
    const pkgDir = pkgDirs[i]!
    const manifest = readInstalledManifest(pkgDir)
    if (!manifest) {
      continue
    }
    packagesScanned += 1
    const files = collectPackageBundleFiles(pkgDir)
    if (files.length >= MAX_FILES_PER_PACKAGE) {
      packagesTruncated += 1
    }
    // One finding per shape per package. A shape repeated across every chunk
    // of a dual esm/cjs build is the same fact, and the first file that
    // carried it is the receipt an operator needs.
    const seen = new Set<string>()
    for (let j = 0, fileLength = files.length; j < fileLength; j += 1) {
      const filePath = files[j]!
      let st: { mtimeMs: number; size: number }
      try {
        st = statSync(filePath)
      } catch {
        continue
      }
      if (st.size > MAX_SCAN_FILE_BYTES) {
        filesSkippedTooLarge += 1
        continue
      }
      filesScanned += 1
      bytesScanned += st.size
      const scanned = scanPayloadFileCached(
        filePath,
        st.size,
        st.mtimeMs,
        diskCache,
        nextDiskCache,
      )
      if (scanned.dirty) {
        diskCacheDirty = true
      }
      recordPackageHits(
        repoRoot,
        manifest,
        filePath,
        scanned.hits,
        seen,
        findings,
      )
    }
  }
  if (
    nextDiskCache &&
    (diskCacheDirty || nextDiskCache.size !== diskCache!.size)
  ) {
    savePayloadDiskCache(repoRoot, nextDiskCache)
  }
  findings.sort((a, b) => a.baselineKey.localeCompare(b.baselineKey))
  return {
    bytesScanned,
    elapsedMs: Date.now() - startedAt,
    filesScanned,
    filesSkippedTooLarge,
    findings,
    installed: true,
    packagesScanned,
    packagesTruncated,
    storeDir,
  }
}

/**
 * The fail set: findings with no reviewed-baseline entry.
 */
export function unreviewedPayloadFindings(
  findings: readonly TelemetryPayloadFinding[],
): TelemetryPayloadFinding[] {
  return findings.filter(f => !(f.baselineKey in REVIEWED_TELEMETRY_PAYLOADS))
}
