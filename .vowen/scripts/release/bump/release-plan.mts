/**
 * @file Mixed-workspace release unit selection and prerelease propagation in
 *   deterministic topological release order.
 */

import semver from 'semver'

import {
  extractPreid,
  incrementBumpVersion,
  isPrereleaseVersion,
  isValidPreid,
} from './release-version-math.mts'
import { orderWorkspaceUnits, packageKey } from './workspace-graph.mts'

import type { AnchorValidationState } from './anchor-validation.mts'
import type {
  BumpResult,
  BumpResultPackage,
  BumpResultRange,
  BumpResultUnit,
  BumpType,
  BumpUnitReason,
} from './release-version-math.mts'
import type { ReleaseUnit, WorkspaceNode } from './workspace-graph.mts'

export { extractPreid, incrementBumpVersion, isValidPreid }
export type {
  BumpResult,
  BumpResultPackage,
  BumpResultRange,
  BumpResultUnit,
  BumpType,
  BumpUnitReason,
}

export interface ReleasePick {
  readonly unit: ReleaseUnit
  readonly reason: BumpUnitReason
  readonly type: BumpType | 'exact'
  readonly from: string
  readonly to: string
}

export interface ReleasePlanInput {
  readonly units: readonly ReleaseUnit[]
  readonly independent: boolean
  readonly targets?: ReadonlySet<ReleaseUnit> | undefined
  readonly states: ReadonlyMap<ReleaseUnit, AnchorValidationState>
  readonly changed: ReadonlySet<ReleaseUnit>
  readonly type?: BumpType | undefined
  readonly exact?: string | undefined
  readonly all?: boolean | undefined
  readonly adopt?: boolean | undefined
  readonly preid?: string | undefined
  readonly basePreid?: string | undefined
}

/**
 * Compute the transitive scope of units selected by `targets` plus every unit
 * that depends on them at runtime.
 */
export function selectTargetScope(
  units: readonly ReleaseUnit[],
  targets?: ReadonlySet<ReleaseUnit> | undefined,
): ReleaseUnit[] {
  if (!targets) {
    return [...units]
  }
  const found = new Set(targets)
  for (let size = 0; size !== found.size;) {
    size = found.size
    for (const unit of units) {
      if ([...unit.deps].some(dep => found.has(dep))) {
        found.add(unit)
      }
    }
  }
  return units.filter(unit => found.has(unit))
}

function resolveSeedReason(
  unit: ReleaseUnit,
  input: {
    readonly adopt: boolean
    readonly all: boolean
    readonly changed: ReadonlySet<ReleaseUnit>
    readonly states: ReadonlyMap<ReleaseUnit, AnchorValidationState>
    readonly targets: ReadonlySet<ReleaseUnit> | undefined
  },
): BumpUnitReason | undefined {
  if (input.targets?.has(unit)) {
    return 'target'
  }
  const state = input.states.get(unit)
  if (!state || input.targets) {
    return undefined
  }
  if (state.kind === 'first') {
    return 'first'
  }
  if (state.kind === 'missing') {
    return input.adopt ? 'adopted' : undefined
  }
  if (input.changed.has(unit)) {
    return 'changed'
  }
  return input.all ? 'all' : undefined
}

function expandSelectedDependents(
  units: readonly ReleaseUnit[],
  seeds: ReadonlyMap<ReleaseUnit, BumpUnitReason>,
  states: ReadonlyMap<ReleaseUnit, AnchorValidationState>,
  independent: boolean,
): Set<ReleaseUnit> {
  const selected = new Set(seeds.keys())
  for (let size = 0; independent && size !== selected.size;) {
    size = selected.size
    for (const unit of units) {
      if (states.has(unit) && [...unit.deps].some(dep => selected.has(dep))) {
        selected.add(unit)
      }
    }
  }
  return selected
}

function findPrereleaseTriggeredDependents(
  dependents: readonly ReleaseUnit[],
  selected: ReadonlySet<ReleaseUnit>,
  nextVersions: ReadonlyMap<ReleaseUnit, string>,
): Set<ReleaseUnit> {
  const triggered = new Set<ReleaseUnit>()
  const producesPrerelease = (unit: ReleaseUnit): boolean => {
    const planned = nextVersions.get(unit)
    return planned
      ? isPrereleaseVersion(planned)
      : isPrereleaseVersion(unit.version) || triggered.has(unit)
  }
  for (let size = -1; size !== triggered.size;) {
    size = triggered.size
    for (const unit of dependents) {
      if (
        [...unit.deps].some(dep => selected.has(dep) && producesPrerelease(dep))
      ) {
        triggered.add(unit)
      }
    }
  }
  return triggered
}

function resolveInheritedPreid(
  unit: ReleaseUnit,
  context: {
    readonly basePreid: string
    readonly nextVersions: ReadonlyMap<ReleaseUnit, string>
    readonly preid: string | undefined
    readonly seeds: ReadonlyMap<ReleaseUnit, BumpUnitReason>
    readonly selected: ReadonlySet<ReleaseUnit>
  },
): string {
  const upstreamIds = new Set<string>()
  const visited = new Set<ReleaseUnit>([unit])
  const queue = [...unit.deps].filter(dep => context.selected.has(dep))
  while (queue.length > 0) {
    const dep = queue.pop()!
    if (visited.has(dep)) {
      continue
    }
    visited.add(dep)
    const candidateVersion = context.seeds.has(dep)
      ? context.nextVersions.get(dep)
      : isPrereleaseVersion(dep.version)
        ? dep.version
        : undefined
    const id = candidateVersion ? extractPreid(candidateVersion) : undefined
    if (id && isValidPreid(id)) {
      upstreamIds.add(id)
    }
    for (const upstream of dep.deps) {
      if (context.selected.has(upstream)) {
        queue.push(upstream)
      }
    }
  }
  return upstreamIds.size === 1
    ? [...upstreamIds][0]!
    : (context.preid ?? context.basePreid)
}

function assignSeedVersions(
  seeds: ReadonlyMap<ReleaseUnit, BumpUnitReason>,
  config: {
    readonly basePreid: string
    readonly exact: string | undefined
    readonly preid: string | undefined
    readonly type: BumpType | undefined
  },
  nextVersions: Map<ReleaseUnit, string>,
  pickTypes: Map<ReleaseUnit, BumpType | 'exact'>,
): void {
  const bumpType = config.type ?? 'patch'
  for (const unit of seeds.keys()) {
    try {
      nextVersions.set(
        unit,
        config.exact ??
          incrementBumpVersion(
            unit.version,
            bumpType,
            config.preid,
            config.basePreid,
          ),
      )
    } catch {
      const ofName = unit.name ? ` of "${unit.name}"` : ''
      throw new Error(
        `Cannot continue the "${unit.version}" prerelease${ofName}; use an exact version`,
      )
    }
    pickTypes.set(unit, config.exact ? 'exact' : bumpType)
  }
}

function assignDependentVersions(
  dependents: readonly ReleaseUnit[],
  context: {
    readonly basePreid: string
    readonly preid: string | undefined
    readonly seeds: ReadonlyMap<ReleaseUnit, BumpUnitReason>
    readonly selected: ReadonlySet<ReleaseUnit>
  },
  nextVersions: Map<ReleaseUnit, string>,
  pickTypes: Map<ReleaseUnit, BumpType | 'exact'>,
): void {
  const prereleaseTriggered = findPrereleaseTriggeredDependents(
    dependents,
    context.selected,
    nextVersions,
  )
  for (const unit of dependents) {
    if (isPrereleaseVersion(unit.version)) {
      try {
        nextVersions.set(unit, incrementBumpVersion(unit.version, 'prerelease'))
      } catch {
        const ofName = unit.name ? ` of "${unit.name}"` : ''
        throw new Error(
          `Cannot continue the "${unit.version}" prerelease${ofName}; release it as a target with an exact version first`,
        )
      }
      pickTypes.set(unit, 'prerelease')
    } else if (!prereleaseTriggered.has(unit)) {
      nextVersions.set(unit, incrementBumpVersion(unit.version, 'patch'))
      pickTypes.set(unit, 'patch')
    }
  }
  for (const unit of dependents) {
    if (nextVersions.has(unit)) {
      continue
    }
    const inheritedPreid = resolveInheritedPreid(unit, {
      ...context,
      nextVersions,
    })
    nextVersions.set(
      unit,
      incrementBumpVersion(unit.version, 'prepatch', inheritedPreid),
    )
    pickTypes.set(unit, 'prepatch')
  }
}

/**
 * Select the units to release with their reasons and next versions in
 * topological release order, propagating prereleases across transitive
 * runtime dependents so stable dependents never ship depending on a prerelease.
 */
export function planReleasePicks(input: ReleasePlanInput): ReleasePick[] {
  const {
    adopt = false,
    all = false,
    basePreid = 'next',
    changed,
    exact,
    independent,
    preid,
    states,
    targets,
    type,
    units,
  } = input

  const seeds = new Map<ReleaseUnit, BumpUnitReason>()
  for (const unit of units) {
    const reason = resolveSeedReason(unit, {
      adopt,
      all,
      changed,
      states,
      targets,
    })
    if (reason) {
      seeds.set(unit, reason)
    }
  }

  const selected = expandSelectedDependents(units, seeds, states, independent)
  const nextVersions = new Map<ReleaseUnit, string>()
  const pickTypes = new Map<ReleaseUnit, BumpType | 'exact'>()

  assignSeedVersions(
    seeds,
    { basePreid, exact, preid, type },
    nextVersions,
    pickTypes,
  )
  const dependents = [...selected].filter(unit => !seeds.has(unit))
  assignDependentVersions(
    dependents,
    { basePreid, preid, seeds, selected },
    nextVersions,
    pickTypes,
  )

  const ordered = orderWorkspaceUnits(
    [...selected],
    unit => unit.name ?? '',
    unit => unit.deps,
  )

  const picks: ReleasePick[] = ordered.map(unit => ({
    unit,
    reason: seeds.get(unit) ?? 'dependent',
    type: pickTypes.get(unit) ?? 'patch',
    from: unit.version,
    to: nextVersions.get(unit) ?? unit.version,
  }))

  for (const pick of picks) {
    if (semver.compare(pick.to, pick.from) <= 0) {
      const ofName = pick.unit.name ? ` of "${pick.unit.name}"` : ''
      throw new Error(
        `The next version${ofName} must be greater than ${pick.from}, but is ${pick.to}`,
      )
    }
  }

  return picks
}

export function orderUnitMembers(unit: ReleaseUnit): WorkspaceNode[] {
  const byKey = new Map(unit.members.map(pkg => [packageKey(pkg), pkg]))
  const depsOf = (pkg: WorkspaceNode): WorkspaceNode[] =>
    pkg.deps
      .filter(dep => dep.kind === 'runtime')
      .map(dep =>
        byKey.get(packageKey({ ecosystem: pkg.ecosystem, name: dep.name })),
      )
      .filter((dep): dep is WorkspaceNode => dep !== undefined)
  return orderWorkspaceUnits(unit.members, pkg => pkg.name, depsOf)
}
