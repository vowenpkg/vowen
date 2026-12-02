/**
 * @file End-to-end mixed npm + Cargo workspace release orchestrator tying
 *   together span editing, transactional rollback, same-commit lockfile
 *   refresh, mixed workspace graph + range rewriting, strict anchor validation.
 *
 *   - release-commit diff filtering, prerelease propagation, and scoped
 *     dirty-tree enforcement.
 */

import { runCapture } from '../../registry/shared.mts'

import {
  findChangedUnitsExcludingReleaseCommits,
  validateManifestVsTagAnchors,
} from './anchor-validation.mts'
import { DIRTY_TREE_POLICIES } from './dirty-tree.mts'
import {
  buildPlannedManifestEdits,
  formatMixedBumpUnitsAndRanges,
  resolveMixedBumpLocksAndDirtyTree,
  toWorkspacePosixRelative,
} from './mixed-workspace-edits.mts'
import {
  isValidPreid,
  planReleasePicks,
  selectTargetScope,
} from './release-plan.mts'
import { executeBumpTransaction } from './transaction.mts'
import {
  buildReleaseUnits,
  discoverMixedWorkspaceNodes,
  formatUnitTag,
  isStrictSemver,
  orderWorkspaceUnits,
  planInternalDependencyRanges,
  unitLabel,
} from './workspace-graph.mts'

import type { AnchorValidationState } from './anchor-validation.mts'
import type { DirtyTreePolicy } from './dirty-tree.mts'
import type { LockfileCommandRunner, TrackedFileChecker } from './lockfile.mts'
import type { BumpResult, BumpType } from './release-plan.mts'
import type { BumpGitRunner } from './transaction.mts'
import type { ReleaseUnit } from './workspace-graph.mts'

export interface MixedWorkspaceBumpOptions {
  readonly top: string
  readonly root?: string | undefined
  readonly input: BumpType | string
  readonly independent?: boolean | undefined
  readonly packages?: readonly string[] | undefined
  readonly groups?: Readonly<Record<string, readonly string[]>> | undefined
  readonly targets?: readonly string[] | undefined
  readonly all?: boolean | undefined
  readonly adopt?: boolean | undefined
  readonly preid?: string | undefined
  readonly basePreid?: string | undefined
  readonly tagTemplate?: string | undefined
  readonly messageTemplate?: string | undefined
  readonly dirtyTreePolicy?: DirtyTreePolicy | undefined
  readonly dryRun?: boolean | undefined
  readonly createTags?: boolean | undefined
  readonly warn?: ((message: string) => void) | undefined
  readonly gitExec?: BumpGitRunner | undefined
  readonly isTracked?: TrackedFileChecker | undefined
  readonly lockCommandRunner?: LockfileCommandRunner | undefined
}

const BUMP_TYPES: readonly BumpType[] = [
  'major',
  'minor',
  'patch',
  'premajor',
  'preminor',
  'prepatch',
  'prerelease',
]

const STABLE_BUMP_TYPES = new Set<BumpType>(['major', 'minor', 'patch'])

async function defaultGitExec(
  args: readonly string[],
  cwd: string,
): Promise<{ readonly code: number; readonly stdout: string }> {
  const result = await runCapture('git', [...args], cwd)
  return { code: result.code, stdout: result.stdout }
}

function validatePreidForTarget(
  preid: string | undefined,
  raw: string,
  exact: string | undefined,
  type: BumpType | undefined,
): void {
  if (preid === undefined) {
    return
  }
  if (exact || (type !== undefined && STABLE_BUMP_TYPES.has(type))) {
    throw new Error(`Cannot use preid with "${raw}"`)
  }
  if (!isValidPreid(preid)) {
    throw new Error(`Invalid preid value: "${preid}"`)
  }
}

function parseMixedBumpTargetOptions(options: {
  readonly all: boolean
  readonly independent: boolean
  readonly input: string
  readonly preid: string | undefined
  readonly targets: readonly string[]
}): {
  readonly exact: string | undefined
  readonly resultType: BumpType | 'exact'
  readonly type: BumpType | undefined
} {
  const raw = options.input.trim()
  const type = BUMP_TYPES.find(name => name === raw.toLowerCase())
  let exact: string | undefined
  if (!type) {
    if (!raw || !isStrictSemver(raw) || raw.includes('+')) {
      throw new Error(`Invalid bump target: "${raw}"`)
    }
    exact = raw
  }
  if (options.all && options.targets.length > 0) {
    throw new Error('Cannot combine all mode with explicit targets')
  }
  validatePreidForTarget(options.preid, raw, exact, type)
  if (options.targets.length > 0 && !options.independent) {
    throw new Error('Targets require independent mode')
  }
  return { exact, resultType: exact ? 'exact' : (type ?? 'patch'), type }
}

function resolveRequestedTargetUnits(
  units: readonly ReleaseUnit[],
  targets: readonly string[],
): Set<ReleaseUnit> | undefined {
  if (targets.length === 0) {
    return undefined
  }
  const targetSet = new Set<ReleaseUnit>()
  const unknown: string[] = []
  for (const targetName of targets) {
    const unit =
      units.find(item => item.name === targetName) ??
      units.find(item => item.members.some(pkg => pkg.name === targetName))
    if (unit) {
      targetSet.add(unit)
    } else {
      unknown.push(targetName)
    }
  }
  if (unknown.length > 0) {
    throw new Error(
      `Unknown targets: ${unknown.map(name => `"${name}"`).join(', ')}`,
    )
  }
  return targetSet
}

function assertNoMissingAnchors(
  scope: readonly ReleaseUnit[],
  states: ReadonlyMap<ReleaseUnit, AnchorValidationState>,
  tagTemplate: string,
  adopt: boolean,
): void {
  if (adopt) {
    return
  }
  const missingUnits = orderWorkspaceUnits(
    scope.filter(unit => states.get(unit)?.kind === 'missing'),
    unit => unit.name ?? '',
    unit => unit.deps,
  )
  if (missingUnits.length === 0) {
    return
  }
  const lines = [
    `No tag found for ${missingUnits.length} unit(s) whose manifest is past 0.0.0:`,
    ...missingUnits.map(
      unit =>
        `  ${unitLabel(unit)}  manifest ${unit.version}  expected tag ${formatUnitTag(tagTemplate, unit, unit.version)}`,
    ),
  ]
  throw new Error(lines.join('\n'))
}

const MIXED_BUMP_DEFAULTS = {
  adopt: false,
  all: false,
  basePreid: 'next',
  createTags: true,
  dirtyTreePolicy: DIRTY_TREE_POLICIES.CLEAN_REQUIRED as DirtyTreePolicy,
  dryRun: false,
  gitExec: defaultGitExec as BumpGitRunner,
  independent: false,
  targets: [] as readonly string[],
  warn: (() => undefined) as (message: string) => void,
}

function normalizeMixedBumpOptions(options: MixedWorkspaceBumpOptions) {
  const defined = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as Partial<MixedWorkspaceBumpOptions>
  const merged = {
    ...MIXED_BUMP_DEFAULTS,
    ...defined,
    input: options.input,
    top: options.top,
  }
  const { independent } = merged
  return {
    ...merged,
    messageTemplate:
      options.messageTemplate ??
      (independent ? 'release: {tags}' : 'chore: bump version to {version}'),
    packageGlobs: options.packages,
    root: options.root ?? options.top,
    tagTemplate:
      options.tagTemplate ?? (independent ? '{name}@{version}' : 'v{version}'),
  }
}

/**
 * End-to-end mixed npm + Cargo workspace release orchestrator combining all
 * six patterns: span editing, transactional rollback, same-commit lockfile
 * refresh, mixed workspace graph + range rewriting, strict anchor validation +
 * release-commit diff filtering, prerelease propagation, scoped dirty-tree
 * policy, and the structured `BumpResult` contract.
 */
export async function executeMixedWorkspaceBump(
  options: MixedWorkspaceBumpOptions,
): Promise<BumpResult> {
  const {
    adopt,
    all,
    basePreid,
    createTags,
    dirtyTreePolicy,
    dryRun,
    gitExec,
    groups,
    independent,
    input,
    isTracked,
    lockCommandRunner,
    messageTemplate,
    packageGlobs,
    preid,
    root,
    tagTemplate,
    targets,
    top,
    warn,
  } = normalizeMixedBumpOptions(options)

  const { exact, resultType, type } = parseMixedBumpTargetOptions({
    all,
    independent,
    input,
    preid,
    targets,
  })

  const headResult = await gitExec(['rev-parse', 'HEAD'], top)
  const head = headResult.code === 0 ? headResult.stdout.trim() : ''
  if (!head) {
    throw new Error('The repository has no commits')
  }

  const nodes = discoverMixedWorkspaceNodes(root, top, warn, {
    packages: packageGlobs,
  })
  const units = buildReleaseUnits(
    { independent, groups, tag: tagTemplate },
    nodes,
  )
  const targetSet = resolveRequestedTargetUnits(units, targets)
  const scope = selectTargetScope(units, targetSet)
  const states = await validateManifestVsTagAnchors({
    top,
    tagTemplate,
    scope,
    gitExec,
  })
  const changed = await findChangedUnitsExcludingReleaseCommits({
    top,
    nodes,
    units,
    states,
    gitExec,
  })
  assertNoMissingAnchors(scope, states, tagTemplate, adopt)

  const picks = planReleasePicks({
    units,
    independent,
    targets: targetSet,
    states,
    changed,
    type,
    exact,
    all,
    adopt,
    preid,
    basePreid,
  })
  if (picks.length === 0) {
    return {
      dryRun,
      type: resultType,
      commit: undefined,
      message: undefined,
      units: [],
      ranges: [],
      files: [],
    }
  }

  const tags = picks.map(pick => formatUnitTag(tagTemplate, pick.unit, pick.to))
  const ranges = planInternalDependencyRanges(nodes, picks)
  const edits = await buildPlannedManifestEdits({
    isTracked,
    picks,
    ranges,
    top,
  })
  const locks = await resolveMixedBumpLocksAndDirtyTree({
    dirtyTreePolicy,
    dryRun,
    edits,
    gitExec,
    isTracked,
    lockCommandRunner,
    nodes,
    picks,
    ranges,
    root,
    top,
    warn,
  })
  const message = messageTemplate
    .replaceAll('{version}', () => picks[0]!.to)
    .replaceAll('{tags}', () => tags.join(', '))
  const { resultRanges, resultUnits } = formatMixedBumpUnitsAndRanges(
    top,
    picks,
    tags,
    ranges,
  )

  if (dryRun) {
    const files = [
      ...new Set(
        [...edits.keys(), ...locks.map(lock => lock.file)].map(file =>
          toWorkspacePosixRelative(top, file),
        ),
      ),
    ].toSorted()
    return {
      dryRun: true,
      type: resultType,
      commit: undefined,
      message,
      units: resultUnits,
      ranges: resultRanges,
      files,
    }
  }

  const output = await executeBumpTransaction({
    top,
    root,
    head,
    edits,
    locks,
    message,
    tags: createTags ? tags : [],
    gitExec,
    lockCommandRunner,
  })

  return {
    dryRun: false,
    type: resultType,
    commit: output.commit,
    message,
    units: resultUnits,
    ranges: resultRanges,
    files: output.files,
  }
}
