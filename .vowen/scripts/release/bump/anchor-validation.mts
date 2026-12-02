/**
 * @file Strict manifest-vs-tag anchor validation and release-commit diff
 *   filtering. Rejects stale manifests whose reachable tags are already ahead
 *   and off-lineage release tags not merged into HEAD. Filters out files only
 *   modified by tagged release commits so bumping one package never spuriously
 *   triggers unrelated packages that share a lockfile or workspace manifest.
 */

import path from 'node:path'

import semver from 'semver'

import { runCapture } from '../../registry/shared.mts'

import { formatUnitTag, stripBuildMetadata } from './workspace-graph.mts'

import type { BumpGitRunner } from './transaction.mts'
import type { ReleaseUnit, WorkspaceNode } from './workspace-graph.mts'

export type AnchorValidationState =
  | { readonly kind: 'normal'; readonly anchor: string }
  | { readonly kind: 'first' }
  | {
      readonly kind: 'missing'
      readonly expectedTag: string
      readonly version: string
    }

/**
 * Shared build inputs of a virtual Cargo workspace rooted above member crates.
 */
const VIRTUAL_CARGO_INPUTS: readonly string[] = [
  'Cargo.toml',
  'Cargo.lock',
  'rust-toolchain',
  'rust-toolchain.toml',
  path.join('.cargo', 'config.toml'),
  path.join('.cargo', 'config'),
]

async function defaultGitExec(
  args: readonly string[],
  cwd: string,
): Promise<{ readonly code: number; readonly stdout: string }> {
  const result = await runCapture('git', [...args], cwd)
  return { code: result.code, stdout: result.stdout }
}

async function listTags(
  top: string,
  mergedOnly: boolean,
  gitExec: BumpGitRunner,
): Promise<string[]> {
  const args = mergedOnly ? ['tag', '--merged', 'HEAD'] : ['tag']
  const result = await gitExec(args, top)
  if (result.code !== 0) {
    return []
  }
  return result.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
}

async function listTagTargetCommits(
  top: string,
  gitExec: BumpGitRunner,
): Promise<Map<string, string>> {
  const result = await gitExec(
    [
      'for-each-ref',
      '--format=%(refname:short)%09%(*objectname)%09%(objectname)',
      'refs/tags',
    ],
    top,
  )
  const targets = new Map<string, string>()
  if (result.code !== 0) {
    return targets
  }
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line.trim()) {
      continue
    }
    const [name, peeled, direct] = line.split('\t')
    const commit = (peeled || direct || '').trim()
    if (name && commit) {
      targets.set(name.trim(), commit)
    }
  }
  return targets
}

async function diffFilesSinceAnchor(
  top: string,
  anchor: string,
  gitExec: BumpGitRunner,
): Promise<string[]> {
  const result = await gitExec(
    ['-c', 'core.quotepath=false', 'diff', '--name-only', `${anchor}..HEAD`],
    top,
  )
  if (result.code !== 0) {
    return []
  }
  return result.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
}

async function commitsSinceAnchor(
  top: string,
  anchor: string,
  gitExec: BumpGitRunner,
): Promise<string[]> {
  const result = await gitExec(['rev-list', `${anchor}..HEAD`], top)
  if (result.code !== 0) {
    return []
  }
  return result.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
}

const GIT_SHOW_BATCH_SIZE = 200

async function filesTouchedByCommits(
  top: string,
  shas: readonly string[],
  gitExec: BumpGitRunner,
): Promise<Set<string>> {
  const touched = new Set<string>()
  for (let start = 0; start < shas.length; start += GIT_SHOW_BATCH_SIZE) {
    const batch = shas.slice(start, start + GIT_SHOW_BATCH_SIZE)
    const result = await gitExec(
      [
        '-c',
        'core.quotepath=false',
        'show',
        '--format=',
        '--name-only',
        '-m',
        ...batch,
      ],
      top,
    )
    if (result.code !== 0) {
      continue
    }
    for (const line of result.stdout.split(/\r?\n/u)) {
      const file = line.trim()
      if (file) {
        touched.add(file)
      }
    }
  }
  return touched
}

/**
 * Validate manifest versions against repository tags for every unit in `scope`:
 *
 * 1. Throws if any reachable tag for a unit is ahead of its manifest version.
 * 2. Throws if a unit's own manifest tag exists in the repo but is not an ancestor
 *    of `HEAD`.
 * 3. Otherwise resolves `normal` (reachable anchor tag), `first` (`0.0.0`), or
 *    `missing` (past `0.0.0` with no tag yet).
 */
export async function validateManifestVsTagAnchors(config: {
  readonly top: string
  readonly tagTemplate: string
  readonly scope: readonly ReleaseUnit[]
  readonly gitExec?: BumpGitRunner | undefined
}): Promise<Map<ReleaseUnit, AnchorValidationState>> {
  const { gitExec = defaultGitExec, scope, tagTemplate, top } = config
  const allTags = new Set(await listTags(top, false, gitExec))
  const reachableTags = new Set(await listTags(top, true, gitExec))
  const states = new Map<ReleaseUnit, AnchorValidationState>()

  for (const unit of scope) {
    const current = stripBuildMetadata(unit.version)
    for (const tagName of reachableTags) {
      const foundVersion = unit.pattern.exec(tagName)?.[1]
      if (foundVersion && semver.compare(foundVersion, current) > 0) {
        throw new Error(
          `"${tagName}" is released, but the manifest says ${current}`,
        )
      }
    }

    const ownTag = formatUnitTag(tagTemplate, unit, current)
    if (reachableTags.has(ownTag)) {
      states.set(unit, { kind: 'normal', anchor: ownTag })
    } else if (allTags.has(ownTag)) {
      throw new Error(
        `The "${ownTag}" release commit is not in the history of HEAD; merge it first`,
      )
    } else if (current === '0.0.0') {
      states.set(unit, { kind: 'first' })
    } else {
      states.set(unit, {
        kind: 'missing',
        expectedTag: ownTag,
        version: current,
      })
    }
  }

  return states
}

/**
 * Determine which units with a `normal` anchor actually changed since their
 * anchor tag, excluding files that were ONLY modified by tagged release
 * commits (e.g. shared lockfiles or `[workspace.dependencies]` edited during
 * another package's release). Virtual Cargo workspace build inputs are
 * attributed to every crate inheriting from that workspace.
 */
export async function findChangedUnitsExcludingReleaseCommits(config: {
  readonly top: string
  readonly nodes: readonly WorkspaceNode[]
  readonly units: readonly ReleaseUnit[]
  readonly states: ReadonlyMap<ReleaseUnit, AnchorValidationState>
  readonly gitExec?: BumpGitRunner | undefined
}): Promise<Set<ReleaseUnit>> {
  const { gitExec = defaultGitExec, nodes, states, top, units } = config

  const dirs = [...new Set(nodes.map(node => node.dir))].toSorted(
    (left, right) => right.length - left.length,
  )
  const crateDirs = new Set(
    nodes.filter(node => node.ecosystem === 'cargo').map(node => node.dir),
  )

  const sharedInputs = new Map<string, WorkspaceNode[]>()
  for (const node of nodes) {
    if (!node.inherits || crateDirs.has(node.inherits)) {
      continue
    }
    for (const inputName of VIRTUAL_CARGO_INPUTS) {
      const file = path.join(node.inherits, inputName)
      sharedInputs.set(file, [...(sharedInputs.get(file) ?? []), node])
    }
  }

  const ownersOf = (absoluteFile: string): WorkspaceNode[] => {
    const dir = dirs.find(
      candidate =>
        absoluteFile === candidate ||
        absoluteFile.startsWith(`${candidate}${path.sep}`),
    )
    const direct = dir ? nodes.filter(node => node.dir === dir) : []
    return [...direct, ...(sharedInputs.get(absoluteFile) ?? [])]
  }

  const releaseCommits = new Set<string>()
  for (const [tagName, commitSha] of await listTagTargetCommits(top, gitExec)) {
    if (units.some(unit => unit.pattern.test(tagName))) {
      releaseCommits.add(commitSha)
    }
  }

  const touchedByAnchor = new Map<string, Set<WorkspaceNode>>()
  const changedUnits = new Set<ReleaseUnit>()

  for (const [unit, state] of states) {
    if (state.kind !== 'normal') {
      continue
    }
    let touchedNodes = touchedByAnchor.get(state.anchor)
    if (!touchedNodes) {
      const diffFiles = await diffFilesSinceAnchor(top, state.anchor, gitExec)
      const shas =
        diffFiles.length > 0
          ? await commitsSinceAnchor(top, state.anchor, gitExec)
          : []
      const releaseTouched = await filesTouchedByCommits(
        top,
        shas.filter(sha => releaseCommits.has(sha)),
        gitExec,
      )
      const nonReleaseTouched = await filesTouchedByCommits(
        top,
        shas.filter(sha => !releaseCommits.has(sha)),
        gitExec,
      )
      const counted = diffFiles.filter(
        file => !releaseTouched.has(file) || nonReleaseTouched.has(file),
      )
      touchedNodes = new Set(
        counted.flatMap(file => ownersOf(path.join(top, file))),
      )
      touchedByAnchor.set(state.anchor, touchedNodes)
    }
    if (unit.members.some(pkg => touchedNodes.has(pkg))) {
      changedUnits.add(unit)
    }
  }

  return changedUnits
}
