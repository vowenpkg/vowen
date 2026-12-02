import { getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateConditionalPath } from '../paths/util.mts'
/*
 * @file Vowen policy (code-as-law): every `.github/actions/vowen/*` composite
 *   declares what it PORTS in the composite → upstream port map
 *   (`_shared/action-port-map.mts`), and every declared port stays in
 *   LOCK-STEP with its `upstream/<owner>-<repo>` reference pin. Three
 *   assertions:
 *   1. the port map is TOTAL — a composite dir with no entry fails, so a new
 *      composite can't land silently unpinned; a Vowen-original declares `[]`.
 *   2. in the template source, every declared port has a `.gitmodules`
 *      reference block that is release-tagged and sha256-stamped — the
 *      provenance anchor `vendor-actions.mts` provisions.
 *   3. `portedAt` equals the pinned tag — a vendor bump without a re-port
 *      review goes red, which IS the lock-step: upstream moved, so the port
 *      must be re-reviewed against the upstream diff before the map advances.
 *   Composite enumeration prefers `template/{base,conditional/*}` (the
 *   template source owns the composites and the pins); a synced member
 *   checks only map totality over its live `.github/actions/vowen/` copies.
 *   Pure filesystem + `.gitmodules` parse — no network, so offline/CI never
 *   flakes. No-ops when the repo carries no vowen composites. See
 *   docs/vowen/agents.md/upstream-references.md.
 *   Usage: node .vowen/scripts/check/action-ports-are-lock-stepped.mts.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../paths.mts'
import {
  COMPOSITE_ACTION_PORTS,
  upstreamSubmoduleName,
} from '../github/action-port-map.mts'
import { parseGitmodules } from '../git/modules.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { CompositePort } from '../github/action-port-map.mts'
import type { GitmodulesEntry } from '../git/modules.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// A release tag carries a `<major>.<minor>` version token — the same rule
// upstream-submodules-are-release-tagged enforces.
const RELEASE_TAG_RE = /\d+\.\d+/

export interface CompositeInventory {
  // Sorted unique composite dir names.
  names: string[]
  // True when enumeration came from template/{base,conditional/*} — the
  // template source, where the pin record lives and both map directions plus
  // the lock-step are enforced.
  templateSource: boolean
}

// Subdirectory names of `<root>` — composites are dirs, never loose files. A
// composite may be grouped one level down (`cargo/auth/action.yml`), which
// names it `<group>/<name>` in the port map.
function compositeNames(root: string): string[] {
  if (!existsSync(root)) {
    return []
  }
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      const groupDir = path.join(root, entry.name)
      if (existsSync(path.join(groupDir, 'action.yml'))) {
        return [entry.name]
      }
      return readdirSync(groupDir, { withFileTypes: true })
        .filter(
          nested =>
            nested.isDirectory() &&
            existsSync(path.join(groupDir, nested.name, 'action.yml')),
        )
        .map(nested => `${entry.name}/${nested.name}`)
    })
}

// The overlay names under template/base/conditional — plain dirs.
function dirNames(root: string): string[] {
  if (!existsSync(root)) {
    return []
  }
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
}

/**
 * Enumerate the vowen composites this repo carries. Template source: the union
 * of template/base/universal and every template/base/conditional overlay.
 * Member: the live `.github/actions/vowen/` copies. Pure filesystem.
 */
export function listVowenComposites(repoRoot: string): CompositeInventory {
  const vowenActions = path.join('.github', 'actions', 'vowen')
  const baseRoot = path.join(
    repoRoot,
    'template',
    'base',
    'universal',
    vowenActions,
  )
  const conditionalRoot = sharedTemplateConditionalPath(repoRoot)
  if (existsSync(baseRoot)) {
    const names = new Set<string>(compositeNames(baseRoot))
    for (const overlay of dirNames(conditionalRoot)) {
      for (const name of compositeNames(
        path.join(conditionalRoot, overlay, vowenActions),
      )) {
        names.add(name)
      }
    }
    return { names: [...names].toSorted(), templateSource: true }
  }
  return {
    names: compositeNames(path.join(repoRoot, vowenActions)).toSorted(),
    templateSource: false,
  }
}

export interface PortMapGaps {
  // Composite dirs with no port-map entry — a new composite that omitted its
  // mapping.
  undeclared: string[]
  // Port-map keys with no composite dir — a renamed/removed composite left a
  // stale entry. Only meaningful in the template source, where every key must
  // resolve.
  stale: string[]
}

/**
 * The two totality directions between the composite inventory and the port
 * map. Pure.
 */
export function findPortMapGaps(
  inventory: CompositeInventory,
  portMap: Readonly<
    Record<string, readonly CompositePort[]>
  > = COMPOSITE_ACTION_PORTS,
): PortMapGaps {
  const keys = new Set(Object.keys(portMap))
  const undeclared = inventory.names.filter(name => !keys.has(name))
  const stale = inventory.templateSource
    ? [...keys].filter(key => !inventory.names.includes(key)).toSorted()
    : []
  return { stale, undeclared }
}

// A branch pin's `portedOn` staleness stamp.
const PORTED_ON_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Whether a port is anchored to a branch SHA rather than a release tag. An
 * upstream that publishes no usable release tag is pinned to a timestamped
 * branch SHA instead. The port then declares `portedSha` + `portedOn`, and the
 * SHA is the lock-step anchor in the tag's place — demanding a tag there would
 * either strand such a port or push it onto a moving alias, whose recorded
 * hash stops being reachable the moment the alias moves.
 */
export function isBranchPinnedPort(port: CompositePort): boolean {
  return !!port.portedSha
}

/**
 * The violation for a reference block whose pinned `branch` is unset, or is
 * not a release tag on a port that declares no branch anchor. Pure.
 */
export function findReleaseTagViolations(
  composite: string,
  sub: string,
  port: CompositePort,
  entry: GitmodulesEntry,
): string[] {
  const branchPinned = isBranchPinnedPort(port)
  if (!entry.branch || (!branchPinned && !RELEASE_TAG_RE.test(entry.branch))) {
    return [
      `${composite}: ${sub} pins branch "${entry.branch ?? '(unset)'}" — not a release tag, and the port declares no portedSha for a branch pin`,
    ]
  }
  return []
}

/**
 * Violations specific to a branch-anchored port: the recorded `portedSha`
 * drifting from the pinned SHA, and a `portedOn` stamp that is not a date.
 * Empty for a tag-anchored port. Pure.
 */
export function findBranchPinViolations(
  composite: string,
  sub: string,
  port: CompositePort,
  entry: GitmodulesEntry,
): string[] {
  if (!isBranchPinnedPort(port)) {
    return []
  }
  const violations: string[] = []
  if (port.portedSha !== entry.ref) {
    violations.push(
      `${composite}: ported at ${String(port.portedSha).slice(0, 12)} but ${port.upstream} is pinned at ${String(entry.ref).slice(0, 12)} — re-review the port against the upstream diff, then bump portedSha and portedOn`,
    )
  }
  if (!PORTED_ON_RE.test(port.portedOn ?? '')) {
    violations.push(
      `${composite}: ${sub} is branch-pinned but portedOn is "${port.portedOn ?? '(unset)'}" — a branch pin has no version, so the YYYY-MM-DD stamp is its only staleness signal`,
    )
  }
  return violations
}

/**
 * Every lock-step violation for ONE declared port whose reference block
 * exists: release-tag shape, branch-pin drift, the `sha256:` content stamp,
 * and the `portedAt` re-port tripwire. Pure.
 */
export function findPortViolations(
  composite: string,
  sub: string,
  port: CompositePort,
  entry: GitmodulesEntry,
): string[] {
  const violations = [
    ...findReleaseTagViolations(composite, sub, port, entry),
    ...findBranchPinViolations(composite, sub, port, entry),
  ]
  if (!entry.headerSha) {
    violations.push(
      `${composite}: ${sub} has no \`sha256:\` content-hash stamp — run \`node .vowen/scripts/gitmodules/hash.mts --write\``,
    )
  }
  if (entry.branch && port.portedAt !== entry.branch) {
    violations.push(
      `${composite}: ported at ${port.portedAt} but ${port.upstream} is pinned at ${entry.branch} — re-review the port against the upstream diff, then bump portedAt`,
    )
  }
  return violations
}

/**
 * Lock-step violations between the declared ports and the `.gitmodules`
 * reference pins: a missing block, a block whose pinned `branch` tag is not a
 * release tag, a missing `sha256:` stamp, or `portedAt` !== the pinned tag —
 * the re-port tripwire. Pure.
 */
export function findLockstepViolations(
  entries: readonly GitmodulesEntry[],
  portMap: Readonly<
    Record<string, readonly CompositePort[]>
  > = COMPOSITE_ACTION_PORTS,
): string[] {
  const byName = new Map(entries.map(entry => [entry.name, entry]))
  const violations: string[] = []
  const composites = Object.keys(portMap).toSorted()
  for (let i = 0, { length } = composites; i < length; i += 1) {
    const composite = composites[i]!
    for (const port of portMap[composite]!) {
      const sub = upstreamSubmoduleName(port.upstream)
      const entry = byName.get(sub)
      if (entry) {
        violations.push(...findPortViolations(composite, sub, port, entry))
      } else {
        violations.push(
          `${composite}: ports ${port.upstream} but .gitmodules has no "${sub}" block — run \`node .vowen/scripts/vendor-actions.mts\``,
        )
      }
    }
  }
  return violations
}

/**
 * Fail the gate when the port map is not total, a declared port lacks its
 * pinned + stamped reference block, or a pin advanced past `portedAt`.
 * Returns the exit code (0 = compliant / no composites, 1 = violation).
 * `portMap` is injectable for tests; production runs on the canonical map.
 */
export function runCheck(
  repoRoot: string,
  portMap: Readonly<
    Record<string, readonly CompositePort[]>
  > = COMPOSITE_ACTION_PORTS,
): number {
  const inventory = listVowenComposites(repoRoot)
  if (inventory.names.length === 0) {
    return 0
  }
  const problems: string[] = []
  const gaps = findPortMapGaps(inventory, portMap)
  for (const name of gaps.undeclared) {
    problems.push(
      `${name}: no port-map entry — declare what it ports in .vowen/scripts/github/action-port-map.mts, or \`[]\` for a Vowen-original`,
    )
  }
  for (const key of gaps.stale) {
    problems.push(
      `${key}: port-map entry has no composite dir — remove the stale entry`,
    )
  }
  // The pin record is template-source-owned; members only mirror composites.
  if (inventory.templateSource) {
    const gitmodulesPath = path.join(repoRoot, '.gitmodules')
    const entries = existsSync(gitmodulesPath)
      ? parseGitmodules(readFileSync(gitmodulesPath, 'utf8'))
      : []
    problems.push(...findLockstepViolations(entries, portMap))
  }
  if (problems.length === 0) {
    return 0
  }
  logger.error(
    [
      '[action-ports-are-lock-stepped] Composite ports are out of lock-step with their upstream pins.',
      '',
      '  Vowen policy: every .github/actions/vowen/* composite declares its ported',
      '  upstream(s) in the port map, every port has a release-tagged + sha256-stamped',
      '  upstream/ reference block, and portedAt equals the pinned tag. Offenders:',
      ...problems.map(p => `    - ${p}`),
      '',
    ].join('\n'),
  )
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks that every vowen composite action's declared ports are in lock-step with their upstream reference pins",
  help: 'Usage: node .vowen/scripts/check/action-ports-are-lock-stepped.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => runCheck(REPO_ROOT), SCRIPT_META)
}
/* c8 ignore stop */
