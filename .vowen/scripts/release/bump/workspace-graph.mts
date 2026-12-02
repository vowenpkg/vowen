/**
 * @file Mixed npm (`package.json`) and Cargo (`Cargo.toml`) workspace graph
 *   discovery, release-unit grouping, and deterministic topological ordering.
 *   Ecosystem parsers live in `./workspace-npm.mts` and
 *   `./workspace-cargo.mts`; dependency range rewriting lives in
 *   `./workspace-ranges.mts`.
 */

import {
  cargoPathDependencies,
  discoverCargoNodes,
  discoverCargoWorkspaceMembers,
  findCargoWorkspaceRoot,
  parseCargoToml,
  readCargoCrateNode,
} from './workspace-cargo.mts'
import {
  discoverNpmWorkspaceGlobs,
  expandWorkspaceDirectories,
  parseJsonManifest,
  readNpmPackageNode,
} from './workspace-npm.mts'
import {
  escapeRegExp,
  formatUnitTag,
  isStrictSemver,
  packageKey,
  planInternalDependencyRanges,
  rewriteDependencyRange,
  SEMVER_TAG_PATTERN,
  stripBuildMetadata,
  unitLabel,
} from './workspace-ranges.mts'

import type {
  BumpDependencyKind,
  BumpEcosystem,
  PlannedDependencyRange,
  ReleaseUnit,
  ReleaseUnitConfig,
  WorkspaceDependencyEdge,
  WorkspaceDependencyRange,
  WorkspaceNode,
  WorkspaceVersionPointer,
} from './workspace-ranges.mts'

export {
  cargoPathDependencies,
  discoverCargoWorkspaceMembers,
  discoverNpmWorkspaceGlobs,
  findCargoWorkspaceRoot,
  formatUnitTag,
  isStrictSemver,
  packageKey,
  parseCargoToml,
  parseJsonManifest,
  planInternalDependencyRanges,
  readCargoCrateNode,
  readNpmPackageNode,
  rewriteDependencyRange,
  SEMVER_TAG_PATTERN,
  stripBuildMetadata,
  unitLabel,
}
export type {
  BumpDependencyKind,
  BumpEcosystem,
  PlannedDependencyRange,
  ReleaseUnit,
  ReleaseUnitConfig,
  WorkspaceDependencyEdge,
  WorkspaceDependencyRange,
  WorkspaceNode,
  WorkspaceVersionPointer,
}

/**
 * Discover all npm packages and Cargo crates in a single-package, monorepo, or
 * mixed npm + Cargo workspace rooted at `root`.
 */
export function discoverMixedWorkspaceNodes(
  root: string,
  top: string,
  warn: (message: string) => void,
  options: { readonly packages?: readonly string[] | undefined } = {},
): WorkspaceNode[] {
  const nodes: WorkspaceNode[] = []
  const seen = new Set<string>()

  const pushNode = (node: WorkspaceNode | undefined): void => {
    if (!node) {
      return
    }
    const id = `${node.ecosystem}:${node.dir}`
    if (seen.has(id)) {
      return
    }
    seen.add(id)
    nodes.push(node)
  }

  if (options.packages && options.packages.length > 0) {
    for (const dir of expandWorkspaceDirectories(root, options.packages)) {
      pushNode(readNpmPackageNode(dir, warn))
      pushNode(readCargoCrateNode(dir, top, warn))
    }
    return nodes
  }

  const npmGlobs = discoverNpmWorkspaceGlobs(root)
  const npmDirs = npmGlobs
    ? expandWorkspaceDirectories(root, ['.', ...npmGlobs])
    : [root]
  for (const dir of npmDirs) {
    pushNode(readNpmPackageNode(dir, warn))
  }

  discoverCargoNodes(root, top, warn, expandWorkspaceDirectories, pushNode)
  return nodes
}

/**
 * Deterministic topological sort: every item appears after its dependencies,
 * picking the lexicographically smallest ready item first (and breaking cycles
 * at the smallest remaining name).
 */
export function orderWorkspaceUnits<T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  depsOf: (item: T) => Iterable<T>,
): T[] {
  const pending = new Set(items)
  const output: T[] = []
  const smallest = (list: readonly T[]): T =>
    list.reduce((left, right) => (nameOf(right) < nameOf(left) ? right : left))

  while (pending.size > 0) {
    const list = [...pending]
    const ready = list.filter(item =>
      [...depsOf(item)].every(dep => dep === item || !pending.has(dep)),
    )
    const chosen = smallest(ready.length > 0 ? ready : list)
    pending.delete(chosen)
    output.push(chosen)
  }
  return output
}

function indexNodesByName(
  nodes: readonly WorkspaceNode[],
): Map<string, WorkspaceNode[]> {
  const byName = new Map<string, WorkspaceNode[]>()
  for (const node of nodes) {
    byName.set(node.name, [...(byName.get(node.name) ?? []), node])
  }
  return byName
}

function assignExplicitGroups(
  groups: Readonly<Record<string, readonly string[]>>,
  byName: ReadonlyMap<string, WorkspaceNode[]>,
  owner: Map<WorkspaceNode, string>,
  sets: Map<string | undefined, WorkspaceNode[]>,
): void {
  for (const [groupName, memberNames] of Object.entries(groups)) {
    const members: WorkspaceNode[] = []
    for (const memberName of memberNames) {
      const candidates = byName.get(memberName)
      if (!candidates || candidates.length === 0) {
        throw new Error(
          `Unknown package "${memberName}" in group "${groupName}"`,
        )
      }
      const versionedCandidates = candidates.filter(node => node.version)
      if (versionedCandidates.length === 0) {
        throw new Error(
          `Package "${memberName}" in group "${groupName}" has no version`,
        )
      }
      for (const node of versionedCandidates) {
        const existingGroup = owner.get(node)
        if (existingGroup) {
          throw new Error(
            `Package "${memberName}" is in groups "${existingGroup}" and "${groupName}"`,
          )
        }
        owner.set(node, groupName)
        members.push(node)
      }
    }
    const sameNameNodes = byName.get(groupName) ?? []
    if (
      sameNameNodes.length > 0 &&
      sameNameNodes.every(node => !members.includes(node))
    ) {
      throw new Error(
        `Group "${groupName}" has the name of a package that is not its member`,
      )
    }
    sets.set(groupName, members)
  }
}

function assignSharedCargoGroups(
  versioned: readonly WorkspaceNode[],
  owner: Map<WorkspaceNode, string>,
  sets: Map<string | undefined, WorkspaceNode[]>,
): void {
  const sharedCargo = new Map<string, WorkspaceNode[]>()
  for (const node of versioned) {
    if (node.inherits) {
      sharedCargo.set(node.inherits, [
        ...(sharedCargo.get(node.inherits) ?? []),
        node,
      ])
    }
  }
  for (const [workspace, crates] of sharedCargo) {
    if (crates.length < 2) {
      continue
    }
    const crateList = crates.map(crate => `"${crate.name}"`).join(', ')
    const assignedGroups = [
      ...new Set(
        crates
          .map(crate => owner.get(crate))
          .filter((name): name is string => name !== undefined),
      ),
    ]
    if (assignedGroups.length > 1) {
      throw new Error(
        `Crates ${crateList} share [workspace.package] version, but are in groups "${assignedGroups.join('" and "')}"`,
      )
    }
    const groupName =
      assignedGroups[0] ?? crates.find(crate => crate.dir === workspace)?.name
    if (!groupName) {
      throw new Error(
        `Crates ${crateList} share [workspace.package] version; group them explicitly`,
      )
    }
    const ungrouped = crates.filter(crate => !owner.has(crate))
    for (const crate of ungrouped) {
      owner.set(crate, groupName)
    }
    sets.set(groupName, [...(sets.get(groupName) ?? []), ...ungrouped])
  }
}

function compileUnitTagPattern(
  tagTemplate: string,
  name: string | undefined,
): RegExp {
  let source = escapeRegExp(tagTemplate).replaceAll(
    escapeRegExp('{name}'),
    () => escapeRegExp(name ?? ''),
  )
  const marker = escapeRegExp('{version}')
  const at = source.indexOf(marker)
  if (at === -1) {
    throw new Error(`Tag template "${tagTemplate}" must contain "{version}"`)
  }
  source =
    source.slice(0, at) +
    `(${SEMVER_TAG_PATTERN})` +
    source.slice(at + marker.length).replaceAll(marker, () => '\\1')
  return new RegExp(`^${source}$`, 'u')
}

interface MutableReleaseUnit extends ReleaseUnit {
  readonly deps: Set<ReleaseUnit>
}

function wireUnitDependencies(
  mutableUnits: readonly MutableReleaseUnit[],
): void {
  const unitByPackage = new Map<string, ReleaseUnit>()
  for (const unit of mutableUnits) {
    for (const pkg of unit.members) {
      unitByPackage.set(packageKey(pkg), unit)
    }
  }
  for (const unit of mutableUnits) {
    for (const pkg of unit.members) {
      for (const dep of pkg.deps) {
        if (dep.kind !== 'runtime') {
          continue
        }
        const upstream = unitByPackage.get(
          packageKey({ ecosystem: pkg.ecosystem, name: dep.name }),
        )
        if (upstream && upstream !== unit) {
          unit.deps.add(upstream)
        }
      }
    }
  }
}

/**
 * Group versioned workspace nodes into release units according to lockstep or
 * independent configuration, including shared `[workspace.package].version`
 * Cargo crates, and build their runtime dependency graph.
 */
export function buildReleaseUnits(
  config: ReleaseUnitConfig,
  nodes: readonly WorkspaceNode[],
): ReleaseUnit[] {
  const versioned = nodes.filter(node => node.version !== undefined)
  const sets = new Map<string | undefined, WorkspaceNode[]>()

  if (!config.independent) {
    if (versioned.length > 0) {
      sets.set(undefined, versioned)
    }
  } else {
    const byName = indexNodesByName(nodes)
    const owner = new Map<WorkspaceNode, string>()
    assignExplicitGroups(config.groups ?? {}, byName, owner, sets)
    assignSharedCargoGroups(versioned, owner, sets)
    for (const node of versioned) {
      if (owner.has(node)) {
        continue
      }
      if (sets.has(node.name)) {
        throw new Error(
          `Duplicate package name "${node.name}" across ecosystems; group them explicitly`,
        )
      }
      sets.set(node.name, [node])
    }
  }

  const mutableUnits = [...sets].map(([name, members]) => {
    const versions = [...new Set(members.map(node => node.version?.value))]
    if (versions.length > 1) {
      const details = members
        .map(node => `\n${node.name}  ${node.version?.value}`)
        .join('')
      throw new Error(
        name
          ? `The members of "${name}" must share one version:${details}`
          : `All packages must share one version in lockstep mode:${details}`,
      )
    }
    return {
      name,
      members,
      version: String(versions[0]),
      pattern: compileUnitTagPattern(config.tag, name),
      deps: new Set<ReleaseUnit>(),
    }
  })

  wireUnitDependencies(mutableUnits)
  return mutableUnits
}
