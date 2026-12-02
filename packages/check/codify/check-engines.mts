#!/usr/bin/env node
/**
 * @file Enforce runtime engine constraint hygiene across root and workspace
 *   `package.json` manifests:
 *
 *   - Mandate `engines.node` on root and publishable workspace manifests.
 *   - Enforce the post-eMudhra / Brotli security floors on `engines.node`
 *     (`^22.23.4`, `^24.22.1`, `>=26.12.1`, or `>=27`).
 *   - Reject wildcard `engines` ranges (`*` / `latest`).
 *   - Validate `devEngines` entries have non-empty name & version and forbid
 *     `onFail: "ignore"`.
 *
 * @law-upstream {"lawId":"node-security-floors","repo":"nodejs/node","issue":"post-eMudhra-brotli-floors","kind":"advisory","checkedTag":"v26.12.1","sourceUrl":"https://nodejs.org/en/blog/vulnerability/"}
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { listWorkspacePackageJsons, readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex } from './shared.mts'

export interface EnginesViolation {
  rule:
    | 'missing-node-engine'
    | 'wildcard-engine-range'
    | 'node-engine-below-security-floor'
    | 'invalid-dev-engine-entry'
    | 'dev-engine-onfail-ignore'
  target: string
  message: string
}

export interface EnginesCheckSummary {
  ok: boolean
  checkedEngines: number
  violations: EnginesViolation[]
}

// Minimum patched Node.js versions per release line (post-eMudhra CA & Brotli fixes).
export const NODE_SECURITY_FLOORS: Readonly<
  Record<number, readonly [number, number, number]>
> = Object.freeze({
  22: [22, 23, 4],
  24: [24, 22, 1],
  26: [26, 12, 1],
})

const CARET_BRANCH_RE = /^\^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?$/u
const GTE_BRANCH_RE =
  /^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?(?:\s+<(\d+)(?:\.(\d+))?(?:\.(\d+))?)?$/u
const EXACT_BRANCH_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compareSemverTuple(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  if (left[0] !== right[0]) {
    return left[0] - right[0]
  }
  if (left[1] !== right[1]) {
    return left[1] - right[1]
  }
  return left[2] - right[2]
}

function meetsNodeFloor(version: readonly [number, number, number]): boolean {
  if (version[0] >= 27) {
    return true
  }
  const floor = NODE_SECURITY_FLOORS[version[0]]
  return floor !== undefined && compareSemverTuple(version, floor) >= 0
}

function isNodeBranchSafe(branch: string): boolean {
  const trimmed = branch.trim()
  const caretOrExact =
    CARET_BRANCH_RE.exec(trimmed) ?? EXACT_BRANCH_RE.exec(trimmed)
  if (caretOrExact) {
    return meetsNodeFloor([
      Number(caretOrExact[1]),
      Number(caretOrExact[2] ?? 0),
      Number(caretOrExact[3] ?? 0),
    ])
  }
  const gte = GTE_BRANCH_RE.exec(trimmed)
  if (!gte) {
    return false
  }
  const major = Number(gte[1])
  const version: [number, number, number] = [
    major,
    Number(gte[2] ?? 0),
    Number(gte[3] ?? 0),
  ]
  if (!meetsNodeFloor(version)) {
    return false
  }
  // Unbounded `>=22.23.4` or `>=24.22.1` would allow unpatched 24.0 / 26.0.
  if (major < 26) {
    const upperMajor = gte[4] === undefined ? undefined : Number(gte[4])
    return upperMajor !== undefined && upperMajor <= major + 1
  }
  return true
}

export function isNodeEngineRangeSafe(range: string): boolean {
  const branches = range
    .split('||')
    .map(part => part.trim())
    .filter(Boolean)
  if (branches.length === 0) {
    return false
  }
  return branches.every(isNodeBranchSafe)
}

function checkDevEnginesBlock(
  devEngines: Record<string, unknown>,
  prefix: string,
  violations: EnginesViolation[],
): number {
  let checked = 0
  for (const [group, rawEntries] of Object.entries(devEngines)) {
    const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries]
    for (const entry of entries) {
      checked += 1
      if (!isRecord(entry)) {
        violations.push({
          rule: 'invalid-dev-engine-entry',
          target: `${prefix}devEngines.${group}`,
          message: `Entry in devEngines.${group} must be an object with name and version.`,
        })
        continue
      }
      const name = typeof entry['name'] === 'string' ? entry['name'].trim() : ''
      const version =
        typeof entry['version'] === 'string' ? entry['version'].trim() : ''
      if (!name || !version || version === '*') {
        violations.push({
          rule: 'invalid-dev-engine-entry',
          target: `${prefix}devEngines.${group}.${name || 'unknown'}`,
          message: `devEngines.${group} entry must define a non-empty name and pinned version range.`,
        })
      }
      if (entry['onFail'] === 'ignore') {
        violations.push({
          rule: 'dev-engine-onfail-ignore',
          target: `${prefix}devEngines.${group}.${name || 'unknown'}`,
          message: `devEngines.${group} entry "${name}" sets onFail: "ignore"; use "error" or "warn".`,
        })
      }
    }
  }
  return checked
}

function checkEnginesBlock(
  engines: Record<string, unknown>,
  prefix: string,
  violations: EnginesViolation[],
): number {
  let checked = 0
  for (const [engineName, rawRange] of Object.entries(engines)) {
    checked += 1
    const range = typeof rawRange === 'string' ? rawRange.trim() : ''
    if (!range || range === '*' || range === 'latest') {
      violations.push({
        rule: 'wildcard-engine-range',
        target: `${prefix}engines.${engineName}`,
        message: `Engine "${engineName}" has empty or wildcard range "${range}"; specify a concrete minimum version.`,
      })
      continue
    }
    if (engineName === 'node' && !isNodeEngineRangeSafe(range)) {
      violations.push({
        rule: 'node-engine-below-security-floor',
        target: `${prefix}engines.node`,
        message: `engines.node "${range}" allows unpatched Node.js releases; require ^22.23.4, ^24.22.1, or >=26.12.1.`,
      })
    }
  }
  return checked
}

export function checkEnginesManifest(
  manifest: Record<string, unknown>,
  options: { targetPrefix?: string; requireNodeEngine?: boolean } = {},
): EnginesCheckSummary {
  const violations: EnginesViolation[] = []
  const prefix = options.targetPrefix ? `${options.targetPrefix}#` : ''
  let checkedEngines = 0

  const engines = isRecord(manifest['engines'])
    ? manifest['engines']
    : undefined
  if (engines) {
    checkedEngines += checkEnginesBlock(engines, prefix, violations)
  }
  if (
    options.requireNodeEngine &&
    (!engines || !Object.hasOwn(engines, 'node'))
  ) {
    violations.push({
      rule: 'missing-node-engine',
      target: `${prefix}engines.node`,
      message:
        'Manifest must declare engines.node with a post-eMudhra security floor (^22.23.4 || ^24.22.1 || >=26.12.1).',
    })
  }
  if (isRecord(manifest['devEngines'])) {
    checkedEngines += checkDevEnginesBlock(
      manifest['devEngines'],
      prefix,
      violations,
    )
  }

  return {
    ok: violations.length === 0,
    checkedEngines,
    violations,
  }
}

export function checkEngines(rootDir = REPO_ROOT): EnginesCheckSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const hasRoot = index
    ? index.fileSet.has('package.json')
    : existsSync(path.resolve(rootDir, 'package.json'))
  const violations: EnginesViolation[] = []
  let checkedEngines = 0

  if (hasRoot) {
    const rootManifest = readJsonCached(rootDir, 'package.json') as Record<
      string,
      unknown
    >
    const res = checkEnginesManifest(rootManifest, {
      requireNodeEngine: true,
    })
    checkedEngines += res.checkedEngines
    violations.push(...res.violations)
  }

  for (const relPkg of listWorkspacePackageJsons(rootDir, false)) {
    const manifest = readJsonCached(rootDir, relPkg) as Record<string, unknown>
    const requireNodeEngine = manifest['private'] !== true
    const res = checkEnginesManifest(manifest, {
      targetPrefix: relPkg,
      requireNodeEngine,
    })
    checkedEngines += res.checkedEngines
    violations.push(...res.violations)
  }

  return {
    ok: violations.length === 0,
    checkedEngines,
    violations,
  }
}

export function runCheckEnginesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEngines(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Engines check passed (${summary.checkedEngines} constraint(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.target}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate root and workspace package.json engines (mandatory post-eMudhra Node floor) and devEngines constraints',
  help: 'Usage: node check-engines.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEnginesCli, meta)
}
