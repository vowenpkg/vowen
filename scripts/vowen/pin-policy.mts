/**
 * @file Shared dependency-pin classification, downgrade guard, canonical hold
 *   parsing, and repo-local `patchedDependencies` detection for
 *   `scripts/vowen/adopted.mts` and `scripts/update/dep/bump.mts`.
 */

import { compare as compareSemver } from '../../.vowen/scripts/versions/compare.mts'
import { parseWorkspacePatchConfig } from '../../packages/check/codify/pnpm-workspace-patches.mts'
import {
  countIndent,
  parseFlowMapEntries,
  splitKeyValue,
  stripInlineCommentAndQuotes,
} from '../../packages/check/codify/pnpm-workspace-yaml-scan.mts'

export type AdoptedDriftStatus = 'behind' | 'ahead' | 'held' | 'patched'

const SIMPLE_SEMVER_SPEC_RE =
  /^\s*(\^|~|>=|>|=)?\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$/u

const FLOOR_PREFIXES = new Set(['^', '~', '>=', '>'])

export function extractBaseSemver(
  spec: string,
): { readonly prefix: string; readonly version: string } | undefined {
  const m = SIMPLE_SEMVER_SPEC_RE.exec(spec)
  if (!m?.[2]) {
    return undefined
  }
  return { prefix: m[1] ?? '', version: m[2] }
}

/**
 * Returns true when `currentSpec` is strictly newer than `targetVersion` or is
 * a floor range (`^`, `~`, `>=`, `>`) already at-or-above `targetVersion`.
 * Never treats an exact match (`1.0.0` vs `1.0.0`) as ahead.
 */
export function isVersionAheadOrAtFloor(
  currentSpec: string,
  targetVersion: string,
): boolean {
  const cur = extractBaseSemver(currentSpec)
  const target = extractBaseSemver(targetVersion)
  if (!cur || !target) {
    return false
  }
  const cmp = compareSemver(cur.version, target.version)
  if (cmp === undefined) {
    return false
  }
  if (cmp > 0) {
    return true
  }
  return cmp === 0 && FLOOR_PREFIXES.has(cur.prefix)
}

export function parsePatchedSpec(spec: string): {
  readonly pkg: string
  readonly version?: string | undefined
} {
  const trimmed = spec.trim()
  if (!trimmed) {
    return { pkg: '' }
  }
  const searchFrom = trimmed.startsWith('@')
    ? Math.max(trimmed.indexOf('/') + 1, 1)
    : 0
  const atIdx = trimmed.indexOf('@', searchFrom)
  if (atIdx === -1) {
    return { pkg: trimmed }
  }
  const pkg = trimmed.slice(0, atIdx)
  const rawVer = trimmed.slice(atIdx + 1)
  const parenIdx = rawVer.indexOf('(')
  const version = (parenIdx === -1 ? rawVer : rawVer.slice(0, parenIdx)).trim()
  return version ? { pkg, version } : { pkg }
}

export function collectPatchedPackages(
  wsText: string | undefined,
  pkgJson?: Readonly<Record<string, unknown>> | undefined,
): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  const addSpec = (rawSpec: string): void => {
    const parsed = parsePatchedSpec(rawSpec)
    if (!parsed.pkg) {
      return
    }
    const list = (map[parsed.pkg] ??= [])
    if (!list.includes(rawSpec)) {
      list.push(rawSpec)
    }
  }
  if (wsText !== undefined) {
    const parsed = parseWorkspacePatchConfig(wsText)
    for (const patch of parsed.patches) {
      addSpec(patch.spec)
    }
  }
  const pnpmBlock = pkgJson?.['pnpm']
  if (pnpmBlock && typeof pnpmBlock === 'object' && !Array.isArray(pnpmBlock)) {
    const rawPatched = (pnpmBlock as Record<string, unknown>)[
      'patchedDependencies'
    ]
    if (
      rawPatched &&
      typeof rawPatched === 'object' &&
      !Array.isArray(rawPatched)
    ) {
      for (const spec of Object.keys(rawPatched as Record<string, unknown>)) {
        addSpec(spec)
      }
    }
  }
  return map
}

/**
 * Returns the conflicting repo-local patch spec if `pkg` has a local
 * `patchedDependencies` entry that would be invalidated by bumping to
 * `targetVersion` (either an unversioned patch or a patch pinned to a different
 * version). Returns `undefined` when unpatched or already patched for
 * `targetVersion`.
 */
export function findBlockingLocalPatch(
  patchedPackages: Readonly<Record<string, readonly string[]>>,
  pkg: string,
  targetVersion?: string | undefined,
): string | undefined {
  const specs = patchedPackages[pkg]
  if (!specs || specs.length === 0) {
    return undefined
  }
  if (targetVersion === undefined) {
    return specs[0]
  }
  for (const spec of specs) {
    const parsed = parsePatchedSpec(spec)
    if (!parsed.version || parsed.version !== targetVersion) {
      return spec
    }
  }
  return undefined
}

function extractFlowHeldAt(rawValue: string): string | undefined {
  const heldEntry = parseFlowMapEntries(rawValue)?.find(e => e.key === 'heldAt')
  const heldVal = heldEntry
    ? stripInlineCommentAndQuotes(heldEntry.rawValue)
    : ''
  return heldVal || undefined
}

export function parseCatalogHolds(yamlText: string): Record<string, string> {
  const holds: Record<string, string> = {}
  let inHolds = false
  let pkgIndent = -1
  let currentPkg: string | undefined
  for (const line of yamlText.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const indent = countIndent(line)
    if (indent === 0) {
      if (inHolds) {
        break
      }
      inHolds = splitKeyValue(trimmed)?.key === 'catalogHolds'
      continue
    }
    const kv = inHolds ? splitKeyValue(trimmed) : undefined
    if (!kv) {
      continue
    }
    if (pkgIndent === -1 || indent <= pkgIndent) {
      pkgIndent = indent
      currentPkg = kv.key
      const flowHeld = extractFlowHeldAt(kv.rawValue)
      if (flowHeld) {
        holds[currentPkg] = flowHeld
      }
    } else if (currentPkg && kv.key === 'heldAt') {
      const heldVal = stripInlineCommentAndQuotes(kv.rawValue)
      if (heldVal) {
        holds[currentPkg] = heldVal
      }
    }
  }
  return holds
}

export function classifyPinDrift(options: {
  readonly pkg: string
  readonly repoVersion: string
  readonly canonicalVersion: string
  readonly canonicalHolds: Readonly<Record<string, string>>
  readonly patchedPackages: Readonly<Record<string, readonly string[]>>
}): {
  readonly status: AdoptedDriftStatus
  readonly detail?: string | undefined
} {
  const {
    pkg,
    repoVersion,
    canonicalVersion,
    canonicalHolds,
    patchedPackages,
  } = options
  const patchSpec = findBlockingLocalPatch(
    patchedPackages,
    pkg,
    canonicalVersion,
  )
  if (patchSpec) {
    return { status: 'patched', detail: patchSpec }
  }
  const heldAt = canonicalHolds[pkg]
  if (heldAt) {
    const repoBase = extractBaseSemver(repoVersion)
    if (
      repoBase?.version === heldAt ||
      isVersionAheadOrAtFloor(repoVersion, heldAt)
    ) {
      return { status: 'held', detail: `heldAt:${heldAt}` }
    }
  }
  if (isVersionAheadOrAtFloor(repoVersion, canonicalVersion)) {
    return { status: 'ahead' }
  }
  return { status: 'behind' }
}
