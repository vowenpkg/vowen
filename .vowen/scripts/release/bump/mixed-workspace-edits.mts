/**
 * @file Manifest/Cargo.lock span edit assembly, lockfile + dirty-tree
 *   pre-flight resolution, and structured `BumpResult` formatting for mixed
 *   npm + Cargo workspace releases.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { inspectDirtyTree } from './dirty-tree.mts'
import { findTrackedLockfiles, planCargoLockChanges } from './lockfile.mts'
import { orderUnitMembers } from './release-plan.mts'
import { editManifestSpans } from './span-edit.mts'

import type { DirtyTreePolicy } from './dirty-tree.mts'
import type {
  LockfileCommandRunner,
  LockfileTarget,
  TrackedFileChecker,
} from './lockfile.mts'
import type {
  BumpResultRange,
  BumpResultUnit,
  ReleasePick,
} from './release-plan.mts'
import type { SpanChange } from './span-edit.mts'
import type { BumpGitRunner } from './transaction.mts'
import type {
  PlannedDependencyRange,
  WorkspaceNode,
} from './workspace-graph.mts'

const WORKSPACE_ROOT_FILES = [
  'package.json',
  'pnpm-workspace.yaml',
  'Cargo.toml',
]

export function toWorkspacePosixRelative(
  top: string,
  filePath: string,
): string {
  return path.relative(top, filePath).split(path.sep).join('/') || '.'
}

export async function buildPlannedManifestEdits(config: {
  readonly isTracked: TrackedFileChecker | undefined
  readonly picks: readonly ReleasePick[]
  readonly ranges: readonly PlannedDependencyRange[]
  readonly top: string
}): Promise<Map<string, string>> {
  const changesByFile = new Map<string, SpanChange[]>()
  const pushChange = (file: string, change: SpanChange): void => {
    const existing = changesByFile.get(file) ?? []
    const pathKey = JSON.stringify(change.path)
    if (!existing.some(item => JSON.stringify(item.path) === pathKey)) {
      changesByFile.set(file, [...existing, change])
    }
  }
  for (const pick of config.picks) {
    for (const pkg of pick.unit.members) {
      if (pkg.version) {
        pushChange(pkg.version.file, { path: pkg.version.path, value: pick.to })
      }
    }
  }
  for (const range of config.ranges) {
    pushChange(range.file, { path: range.path, value: range.to })
  }
  const cargoTargets = config.picks.flatMap(pick =>
    pick.unit.members
      .filter(pkg => pkg.ecosystem === 'cargo')
      .map(pkg => ({
        lockDir: pkg.lock,
        name: pkg.name,
        nextVersion: pick.to,
      })),
  )
  for (const [file, change] of await planCargoLockChanges(
    config.top,
    cargoTargets,
    { isTracked: config.isTracked },
  )) {
    pushChange(file, change)
  }
  const edits = new Map<string, string>()
  for (const [file, fileChanges] of changesByFile) {
    edits.set(
      file,
      editManifestSpans(file, readFileSync(file, 'utf8'), fileChanges),
    )
  }
  return edits
}

export function formatMixedBumpUnitsAndRanges(
  top: string,
  picks: readonly ReleasePick[],
  tags: readonly string[],
  ranges: readonly PlannedDependencyRange[],
): {
  readonly resultRanges: BumpResultRange[]
  readonly resultUnits: BumpResultUnit[]
} {
  const resultUnits: BumpResultUnit[] = picks.map((pick, index) => ({
    name: pick.unit.name,
    type: pick.type,
    tag: tags[index]!,
    from: pick.from,
    to: pick.to,
    reason: pick.reason,
    packages: orderUnitMembers(pick.unit).map(pkg => ({
      name: pkg.name,
      ecosystem: pkg.ecosystem,
      dir: toWorkspacePosixRelative(top, pkg.dir),
      publish: pkg.publish,
    })),
  }))
  const resultRanges: BumpResultRange[] = ranges.map(range => ({
    file: toWorkspacePosixRelative(top, range.file),
    package: range.package,
    dependency: range.dependency,
    field: range.field,
    from: range.from,
    to: range.to,
  }))
  return { resultRanges, resultUnits }
}

export async function resolveMixedBumpLocksAndDirtyTree(config: {
  readonly dirtyTreePolicy: DirtyTreePolicy
  readonly dryRun: boolean
  readonly edits: ReadonlyMap<string, string>
  readonly gitExec: BumpGitRunner
  readonly isTracked: TrackedFileChecker | undefined
  readonly lockCommandRunner: LockfileCommandRunner | undefined
  readonly nodes: readonly WorkspaceNode[]
  readonly picks: readonly ReleasePick[]
  readonly ranges: readonly PlannedDependencyRange[]
  readonly root: string
  readonly top: string
  readonly warn: (message: string) => void
}): Promise<LockfileTarget[]> {
  const touchesNpm =
    config.picks.some(pick =>
      pick.unit.members.some(pkg => pkg.ecosystem === 'npm'),
    ) || config.ranges.some(range => range.file.endsWith('package.json'))
  const locks = touchesNpm
    ? await findTrackedLockfiles(config.root, config.top, config.warn, {
        isTracked: config.isTracked,
        runCommand: config.lockCommandRunner,
      })
    : []
  const releaseFiles = [
    ...config.nodes.flatMap(pkg =>
      pkg.version ? [pkg.file, pkg.version.file] : [pkg.file],
    ),
    ...config.edits.keys(),
    ...locks.map(lock => lock.file),
    ...WORKSPACE_ROOT_FILES.map(name => path.join(config.root, name)),
  ]
  const dirtyVerdict = await inspectDirtyTree({
    top: config.top,
    releaseFiles,
    policy: config.dirtyTreePolicy,
    gitExec: config.gitExec,
  })
  if (
    dirtyVerdict.kind === 'busy' ||
    (dirtyVerdict.kind === 'dirty' && !config.dryRun)
  ) {
    throw new Error(dirtyVerdict.message)
  }
  if (dirtyVerdict.kind === 'dirty') {
    config.warn(dirtyVerdict.message)
  }
  return locks
}
