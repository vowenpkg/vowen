/**
 * @file Queries over the keel's per-path ownership map — the ONE list that
 *   says who owns a tracked path, `keel` or `repo`.
 *   The map is generated into
 *   `scripts/repo/commit-cascade/manifest/keel-files.json` by
 *   `manifest/emit-keel-files.mts`, and it is what the cascade and the
 *   keel-pack both read. Anything asking "who owns this path", "which
 *   directories are segmented", or "is this file allowed to sit here" must
 *   answer from THIS map rather than by walking the tree — a second list
 *   derived from the filesystem drifts the moment the manifest moves.
 *   Findability is the reason this module exists at all. The manifest's
 *   filename reads as "files belonging to keel", so a search for the concept
 *   (segmentation, ownership, keel-vs-repo dirs) never lands on it. These
 *   named exports are the concept, and the keel MCP's `file_ownership` tool
 *   surfaces them without needing to know the filename.
 *   Every query below is pure and takes the map, so a test drives the whole
 *   surface without touching a filesystem.
 */

import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

/**
 * Where the generated ownership map lives, repo-relative. Keel-only: a
 * member checkout has no `commit-cascade`, so a reader must handle absence.
 */
export const KEEL_FILES_MANIFEST_REL =
  'scripts/repo/commit-cascade/manifest/keel-files.json'

/**
 * The two ownership tiers every segmented directory splits into.
 */
export const OWNERSHIP_TIERS: readonly string[] = ['keel', 'repo']

export interface FileOwnershipEntry {
  owner?: string | undefined
  tracked?: boolean | undefined
  conditional?: string | undefined
  removed?: boolean | undefined
}

// The map is parsed straight from generated JSON, whose keys ARE arbitrary
// repo-relative paths, so an index signature is the shape on the wire.
// oxlint-disable-next-line keel/prefer-refined-record -- parsed JSON shape
export type FileOwnershipMap = Record<string, FileOwnershipEntry>

/**
 * Load the ownership map from `repoRoot`, or undefined when this checkout has
 * no manifest.
 *
 * A member checkout carries no `commit-cascade`, so absence is ordinary and
 * reads as "cannot answer here" rather than an error. The caller reports that
 * distinction; silently returning an empty map would make every path look
 * unowned.
 */
export function readFileOwnershipMap(
  repoRoot: string,
  readFileSync: (p: string, enc: 'utf8') => string,
): FileOwnershipMap | undefined {
  try {
    const raw = readFileSync(
      path.join(repoRoot, KEEL_FILES_MANIFEST_REL),
      'utf8',
    )
    const parsed = JSON.parse(raw) as { files?: FileOwnershipMap | undefined }
    return parsed.files
  } catch {
    return undefined
  }
}

/**
 * The ownership record for `filePath`, or undefined when the map says nothing
 * about it.
 *
 * Entries name directories as often as files (`.git-hooks/vowen`,
 * `scripts/repo/bootstrap`), so an exact-match-only lookup answers "unknown"
 * for most real paths. The nearest declared ancestor wins, which is what makes
 * a nested path inherit the tier its directory was assigned.
 */
export function ownerOfPath(
  map: FileOwnershipMap,
  filePath: string,
): FileOwnershipEntry | undefined {
  const target = normalizePath(filePath)
  const exact = map[target]
  if (exact) {
    return exact
  }
  // Walk UP the path rather than scanning every key: the first ancestor found
  // is already the most specific one, so this costs the path's depth instead
  // of the map's size, and it cannot match mid-segment the way a `startsWith`
  // over raw keys does (`scripts` claiming `scripts-extra/`).
  let cursor = target
  for (;;) {
    const slash = cursor.lastIndexOf('/')
    if (slash === -1) {
      return undefined
    }
    cursor = cursor.slice(0, slash)
    const entry = map[cursor]
    if (entry) {
      return entry
    }
  }
}

/**
 * Every directory the map segments into `keel/` + `repo/`, sorted.
 *
 * Derived rather than listed: a hand-kept roster of segmented directories is
 * the second source of truth this module exists to prevent. A parent qualifies
 * as soon as ANY path under it names a tier, so `.github/actions/vowen/install`
 * marks `.github/actions` and nothing above it.
 */
export function segmentedDirs(map: FileOwnershipMap): string[] {
  const parents = new Set<string>()
  const keys = Object.keys(map)
  for (let k = 0, { length: keyCount } = keys; k < keyCount; k += 1) {
    const parts = normalizePath(keys[k]!).split('/')
    for (let i = 0, { length } = parts; i < length; i += 1) {
      if (OWNERSHIP_TIERS.includes(parts[i]!)) {
        parents.add(parts.slice(0, i).join('/') || '.')
      }
    }
  }
  return [...parents].toSorted()
}

/**
 * True when `filePath` sits directly inside a segmented directory instead of
 * under one of its tiers.
 *
 * This is the rule: once a directory is split into `keel/` and `repo/`, a
 * file loose at its top level belongs to neither tier, so no cascade can place
 * it and no member can be told whether to track it.
 */
export function isLooseInSegmentedDir(
  filePath: string,
  segmented: readonly string[],
): boolean {
  const target = normalizePath(filePath)
  const parent = normalizePath(path.posix.dirname(target))
  if (!segmented.includes(parent)) {
    return false
  }
  const child = target.slice(parent === '.' ? 0 : parent.length + 1)
  // A file directly under the parent has no remaining separator; anything with
  // one is already inside a subdirectory and is the tier's problem, not this
  // rule's.
  if (child.includes('/')) {
    return false
  }
  // The tier directory itself sits at the segmented root by definition, so
  // `.git-hooks/vowen` is the split, not something loose beside it.
  return !OWNERSHIP_TIERS.includes(child)
}

/**
 * Every tracked path the map places loose in a segmented directory.
 */
export function looseTrackedPaths(map: FileOwnershipMap): string[] {
  const segmented = segmentedDirs(map)
  const loose: string[] = []
  const keys = Object.keys(map)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    if (map[key]?.tracked === true && isLooseInSegmentedDir(key, segmented)) {
      loose.push(normalizePath(key))
    }
  }
  return loose.toSorted()
}
