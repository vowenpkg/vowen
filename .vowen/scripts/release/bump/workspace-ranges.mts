/**
 * @file Shared mixed-workspace node/unit types, semver and tag helpers, and
 *   precision-preserving internal dependency range rewriting across npm
 *   (`package.json`) and Cargo (`Cargo.toml`) manifests.
 */

import type { SpanPath } from './span-edit.mts'

export type BumpEcosystem = 'npm' | 'cargo'
export type BumpDependencyKind = 'runtime' | 'dev'

export interface WorkspaceVersionPointer {
  readonly value: string
  readonly file: string
  readonly path: SpanPath
}

export interface WorkspaceDependencyEdge {
  readonly name: string
  readonly kind: BumpDependencyKind
}

export interface WorkspaceDependencyRange {
  readonly file: string
  readonly path: SpanPath
  readonly field: string
  readonly dependency: string
  readonly from: string
  /**
   * Package declaring the dependency, or undefined for
   * `[workspace.dependencies]`.
   */
  readonly package?: string | undefined
}

export interface WorkspaceNode {
  readonly name: string
  readonly ecosystem: BumpEcosystem
  readonly dir: string
  readonly file: string
  readonly version: WorkspaceVersionPointer | undefined
  readonly publish: boolean
  readonly deps: WorkspaceDependencyEdge[]
  readonly ranges: WorkspaceDependencyRange[]
  /**
   * Cargo workspace root inherited via `version.workspace = true`.
   */
  readonly inherits?: string | undefined
  /**
   * Directory holding `Cargo.lock` for Cargo crates.
   */
  readonly lock?: string | undefined
}

export interface ReleaseUnit {
  /**
   * Group or package name; undefined in lockstep mode.
   */
  readonly name: string | undefined
  readonly members: readonly WorkspaceNode[]
  readonly version: string
  /**
   * Matches a full tag belonging to this unit and captures its semver version.
   */
  readonly pattern: RegExp
  /**
   * Runtime upstream units that this unit depends on.
   */
  readonly deps: ReadonlySet<ReleaseUnit>
}

export interface ReleaseUnitConfig {
  readonly independent: boolean
  readonly groups?: Readonly<Record<string, readonly string[]>> | undefined
  /**
   * Tag template (`v{version}` for lockstep, `{name}@{version}` for
   * independent).
   */
  readonly tag: string
}

export interface PlannedDependencyRange extends WorkspaceDependencyRange {
  readonly to: string
}

const SEMVER_NUM = String.raw`(?:0|[1-9]\d*)`
const SEMVER_IDENT = String.raw`(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)`

export const SEMVER_TAG_PATTERN = `${SEMVER_NUM}\\.${SEMVER_NUM}\\.${SEMVER_NUM}(?:-${SEMVER_IDENT}(?:\\.${SEMVER_IDENT})*)?`

const STRICT_SEMVER = new RegExp(
  `^(${SEMVER_NUM})\\.(${SEMVER_NUM})\\.(${SEMVER_NUM})(?:-(${SEMVER_IDENT}(?:\\.${SEMVER_IDENT})*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$`,
  'u',
)

const REWRITABLE_RANGE =
  /^(\^|~|=)?v?(?:(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?|(\d+)\.(\d+)|(\d+))$/u

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function stripBuildMetadata(version: string): string {
  return version.replace(/\+.*$/u, '')
}

export function isStrictSemver(version: string): boolean {
  return STRICT_SEMVER.test(version)
}

export function packageKey(pkg: {
  readonly ecosystem: BumpEcosystem
  readonly name: string
}): string {
  return `${pkg.ecosystem}:${pkg.name}`
}

export function unitLabel(unit: {
  readonly name?: string | undefined
}): string {
  return unit.name ?? '(lockstep)'
}

export function formatUnitTag(
  tagTemplate: string,
  unit: { readonly name?: string | undefined },
  version: string,
): string {
  return tagTemplate
    .replaceAll('{name}', () => unit.name ?? '')
    .replaceAll('{version}', () => stripBuildMetadata(version))
}

/**
 * Rewrite an internal dependency range `spec` to `nextVersion`, preserving its
 * `^`, `~`, or `=` prefix and precision (major, major.minor, or full semver).
 * Prerelease targets always write all three version components plus prerelease.
 * Non-semver protocols (`workspace:*`, `catalog:`, `npm:`, `*`, compound
 * ranges) are returned unchanged.
 */
export function rewriteDependencyRange(
  spec: string,
  nextVersion: string,
): string {
  const match = REWRITABLE_RANGE.exec(spec.trim())
  const nextMatch = STRICT_SEMVER.exec(nextVersion)
  if (!match || !nextMatch) {
    return spec
  }
  const prefix = match[1] ?? ''
  const hasPrerelease = nextMatch[4] !== undefined
  if (hasPrerelease || match[2] !== undefined) {
    return `${prefix}${nextVersion}`
  }
  if (match[6] !== undefined) {
    return `${prefix}${nextMatch[1]}.${nextMatch[2]}`
  }
  return `${prefix}${nextMatch[1]}`
}

/**
 * Compute every internal dependency range rewrite across all `package.json`
 * and `Cargo.toml` manifests (including `[workspace.dependencies]`), once per
 * `(file, path)` pair, sorted deterministically.
 */
export function planInternalDependencyRanges(
  nodes: readonly WorkspaceNode[],
  picks: ReadonlyArray<{
    readonly unit: ReleaseUnit
    readonly to: string
  }>,
): PlannedDependencyRange[] {
  const nextVersionByKey = new Map<string, string>()
  for (const pick of picks) {
    for (const pkg of pick.unit.members) {
      nextVersionByKey.set(packageKey(pkg), pick.to)
    }
  }

  const seen = new Set<string>()
  const rewrites: PlannedDependencyRange[] = []
  for (const node of nodes) {
    for (const range of node.ranges) {
      const targetVersion = nextVersionByKey.get(
        packageKey({ ecosystem: node.ecosystem, name: range.dependency }),
      )
      const id = JSON.stringify([range.file, range.path])
      if (!targetVersion || seen.has(id)) {
        continue
      }
      seen.add(id)
      const to = rewriteDependencyRange(range.from, targetVersion)
      if (to !== range.from) {
        rewrites.push({ ...range, to })
      }
    }
  }

  return rewrites.toSorted(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      JSON.stringify(left.path).localeCompare(JSON.stringify(right.path)),
  )
}
