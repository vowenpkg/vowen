/**
 * @file Merge v8 per-tier `coverage-final.<tier>.json` reports (main, isolated,
 *   children) using a max-hit-count strategy: derive aggregate percentages and
 *   persist the folded `coverage-final.json` + `coverage-summary.json` at the
 *   coverage-home root. Extracted from `.vowen/scripts/cover/run.mts` to keep
 *   that runner under the file-size cap. Takes `rootPath` + a logger so it
 *   stays free of module-scoped state (paths re-anchor on `rootPath`).
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { foldSourceFunctionHits } from './coverage-functions.mts'
import { normalizeCoverageLocations } from './coverage-normalize.mts'
import {
  alignCoverage,
  mergeExactCoverageLocations,
  preservesInitializerHits,
} from './coverage-locations.mts'

import {
  COVERAGE_FINAL_CHILDREN_PATH,
  COVERAGE_FINAL_ISOLATED_PATH,
  COVERAGE_FINAL_MAIN_PATH,
  COVERAGE_FINAL_PATH,
  COVERAGE_SUMMARY_PATH,
  REPO_ROOT,
} from '../paths.mts'

export interface CoverageLocation {
  start: { line: number; column: number }
  end: { line: number; column: number }
}

export interface CoverageFileFinal {
  s?: Record<string, number> | undefined
  b?: Record<string, number[]> | undefined
  f?: Record<string, number> | undefined
  statementMap?: Record<string, CoverageLocation> | undefined
  fnMap?: Record<string, unknown> | undefined
  branchMap?: Record<string, unknown> | undefined
}

export interface AggregateCoverage {
  branches: string
  functions: string
  lines: string
  statements: string
  // Line COUNTS behind the `lines` percentage. The percentage alone cannot be
  // folded with another language's number — 90% of 100 lines and 50% of 10_000
  // lines do not average — so the native coverage lanes
  // (../cover/native-lanes.mts) combine the raw counts and re-derive one
  // percentage from the sum.
  coveredLines: number
  // Merged Istanbul entries let grouped thresholds preserve distinct statement
  // and line maps after every coverage tier has been folded.
  files?: Record<string, CoverageFileFinal> | undefined
  totalLines: number
  // Total instrumented statements across the merged report. Zero means the
  // report has no measurable code — the signal the runner pairs with a positive
  // raw-v8-profile count to catch an empty v8→istanbul conversion (a false-green
  // 0.00%) distinctly from a genuine 0%-covered project (statements present,
  // none executed).
  totalStatements: number
}

export interface CoverageMergeLogger {
  warn: (message: string) => void
}

// Thrown when an EXPECTED coverage tier produced no coverage-final.json — a
// suite that ran but dropped its report. Silently skipping it computes the
// aggregate over FEWER tiers and over-reports, a coverage false-green. Callers
// opt into this hard failure by passing `expectedTiers`; cover/run.mts treats it as
// a non-zero exit, distinct from the general merge warning.
export class MissingTierCoverageError extends Error {
  readonly missingTiers: readonly string[]
  constructor(missingTiers: readonly string[]) {
    super(
      `missing coverage for expected tier(s): ${missingTiers.join(', ')} — each ran but produced no coverage-final.json (a dropped tier over-reports the aggregate)`,
    )
    this.name = 'MissingTierCoverageError'
    this.missingTiers = missingTiers
  }
}

function pct(covered: number, total: number): string {
  return total > 0 ? ((covered / total) * 100).toFixed(2) : '0.00'
}

// Max-hit union of two statement/function counter maps. A key present in only
// one side keeps its own count, because the other tier never instrumented it.
function maxHitCounterUnion(
  a: Record<string, number> | undefined,
  b: Record<string, number> | undefined,
): Record<string, number> {
  const merged: Record<string, number> = {}
  for (const id of new Set([
    ...Object.keys(a ?? {}),
    ...Object.keys(b ?? {}),
  ])) {
    merged[id] = Math.max(a?.[id] ?? 0, b?.[id] ?? 0)
  }
  return merged
}

// Max-hit union of two branch-arm count maps. Each value is an array of arm
// hit counts, so the longer array sets the width and a missing arm reads 0.
function maxHitBranchUnion(
  a: Record<string, number[]> | undefined,
  b: Record<string, number[]> | undefined,
): Record<string, number[]> {
  const merged: Record<string, number[]> = {}
  for (const id of new Set([
    ...Object.keys(a ?? {}),
    ...Object.keys(b ?? {}),
  ])) {
    const aArms = a?.[id] ?? []
    const bArms = b?.[id] ?? []
    const longer = aArms.length >= bArms.length ? aArms : bArms
    const counts: number[] = []
    for (let j = 0, { length } = longer; j < length; j += 1) {
      counts[j] = Math.max(aArms[j] ?? 0, bArms[j] ?? 0)
    }
    merged[id] = counts
  }
  return merged
}

/**
 * Max-hit union of two per-file coverage entries. Sound only for the SAME
 * source bytes, identical statement maps — the twin fold verifies byte
 * identity before calling this.
 */
export function mergeFileFinal(
  a: CoverageFileFinal | undefined,
  b: CoverageFileFinal | undefined,
): CoverageFileFinal {
  if (a) {
    a = normalizeCoverageLocations(a)
  }
  if (b) {
    b = normalizeCoverageLocations(b)
  }
  if (a && b) {
    b = alignCoverage(a, b)
  }
  return {
    ...b,
    ...a,
    b: maxHitBranchUnion(a?.b, b?.b),
    f: maxHitCounterUnion(a?.f, b?.f),
    s: maxHitCounterUnion(a?.s, b?.s),
    statementMap: { ...a?.statementMap, ...b?.statementMap },
  }
}

/**
 * Fold byte-identical template/live twins so mirrored source counts ONCE. The
 * vowen measures both `template/base/universal/<x>` (canonical) and `<x>`
 * its synced live mirror; tests import one tier, so the other tier's twin
 * reads uncovered and halves the honest percentage. Every report key under
 * `template/base/universal/` whose live twin is byte-identical on disk folds
 * into the live key (max-hit). Diverged pairs (a preset, a repo-owned hybrid)
 * are genuinely different code and stay separate. No-ops in a member repo (no
 * `template/base/universal/` keys). Returns the folded-pair count.
 */
export async function foldTemplateTwins(
  report: Record<string, CoverageFileFinal>,
): Promise<number> {
  const marker = `${path.sep}template${path.sep}base${path.sep}universal${path.sep}`
  let folded = 0
  const keys = Object.keys(report)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const at = key.indexOf(marker)
    if (at === -1) {
      continue
    }
    const liveKey = key.slice(0, at) + path.sep + key.slice(at + marker.length)
    let identical = false
    try {
      const { 0: templateBytes, 1: liveBytes } = await Promise.all([
        fs.readFile(key, 'utf8'),
        fs.readFile(liveKey, 'utf8'),
      ])
      identical = templateBytes === liveBytes
    } catch {
      // Either side unreadable, template-only file, removed live twin —
      // not a twin pair; leave the entry untouched.
    }
    if (!identical) {
      continue
    }
    report[liveKey] = mergeFileFinal(report[liveKey], report[key])
    delete report[key]
    folded += 1
  }
  return folded
}

// Count the covered branch-arms and covered statements in a single coverage
// entry (a hit count > 0 is "covered"). Used to classify an in-process entry
// as genuinely 0-executed vs partially covered.
export function coveredCounts(entry: CoverageFileFinal | undefined): {
  branches: number
  statements: number
} {
  let branches = 0
  let statements = 0
  const stmtCounts = Object.values(entry?.s ?? {})
  for (let i = 0, { length } = stmtCounts; i < length; i += 1) {
    if (stmtCounts[i]! > 0) {
      statements += 1
    }
  }
  const branchArrs = Object.values(entry?.b ?? {})
  for (let i = 0, { length } = branchArrs; i < length; i += 1) {
    const arr = branchArrs[i]!
    for (let j = 0, { length: len } = arr; j < len; j += 1) {
      if (arr[j]! > 0) {
        branches += 1
      }
    }
  }
  return { branches, statements }
}

// The per-metric coverage rates of one entry, on its OWN maps — the tiers
// segment the same file with different denominators (vitest-v8 vs c8), so
// cross-tier comparison is only meaningful as a rate. An absent metric (no
// functions in the file) reads as rate 1 so it never blocks a comparison.
export function coverageRates(entry: CoverageFileFinal | undefined): {
  branches: number
  functions: number
  statements: number
} {
  function rate(hits: readonly number[]): number {
    if (hits.length === 0) {
      return 1
    }
    let covered = 0
    for (let i = 0, { length } = hits; i < length; i += 1) {
      if (hits[i]! > 0) {
        covered += 1
      }
    }
    return covered / hits.length
  }
  const flatBranches: number[] = []
  const branchArrs = Object.values(entry?.b ?? {})
  for (let i = 0, { length } = branchArrs; i < length; i += 1) {
    flatBranches.push(...branchArrs[i]!)
  }
  return {
    branches: rate(flatBranches),
    functions: rate(Object.values(entry?.f ?? {})),
    statements: rate(Object.values(entry?.s ?? {})),
  }
}

// The caller supplies the same source file. Replacement preserves each hit
// through aligned maps or exact initializer locations with equal denominators.
function childDominates(
  child: CoverageFileFinal,
  inProcess: CoverageFileFinal | undefined,
): boolean {
  if (!inProcess) {
    return false
  }
  let preserved: boolean
  try {
    preserved = preservesHits(inProcess, alignCoverage(inProcess, child))
  } catch {
    preserved = preservesInitializerHits(inProcess, child)
  }
  if (!preserved) {
    return false
  }
  const c = coverageRates(child)
  const p = coverageRates(inProcess)
  return (
    c.branches >= p.branches &&
    c.functions >= p.functions &&
    c.statements >= p.statements &&
    (c.branches > p.branches ||
      c.functions > p.functions ||
      c.statements > p.statements)
  )
}

/**
 * Fold the subprocess CHILDREN tier into the in-process (main/isolated) tiers.
 * Three cases, none of which lowers any file-level ratio:
 *
 * 1. ABSENT in-process — a script entrypoint exercised only via spawn, which the
 *    vitest tiers never loaded, so it has no in-process entry. Gap-fill it
 *    wholesale, added to the isolated map, which the aggregate tallies.
 * 2. LOADED but 0-EXECUTED in-process — a file IMPORTED by a test (so it has an
 *    in-process entry) but whose code runs only in a spawned subprocess. Its
 *    in-process entry reads 0 covered while the children tier holds the real
 *    coverage. vitest-v8 and c8 segment the same file's statements and branches
 *    INCOMPATIBLY (different id counts + statementMaps), so a per-id max-merge
 *    across the tiers is unsound — the children tier is the only truthful
 *    measurement. Replace the 0-entry wholesale. The children entry must itself
 *    cover something, else there is nothing to recover.
 * 3. PARTIALLY covered in-process — union compatible source locations so
 *    complementary executions preserve every covered statement, function, and
 *    branch arm. Unmatched or ambiguous locations keep their in-process
 *    counts.
 */
export function foldChildrenTier(
  mainFinal: Record<string, CoverageFileFinal>,
  isolatedFinal: Record<string, CoverageFileFinal>,
  childrenFinal: Record<string, CoverageFileFinal>,
): void {
  const keys = Object.keys(childrenFinal)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const child = childrenFinal[key]!
    if (!(key in mainFinal) && !(key in isolatedFinal)) {
      isolatedFinal[key] = child
      continue
    }
    if (!hasHits(child)) {
      continue
    }
    for (const tier of [mainFinal, isolatedFinal]) {
      const previous = tier[key]
      if (!previous) {
        continue
      }
      if (!hasHits(previous) || childDominates(child, previous)) {
        tier[key] = child
        continue
      }
      try {
        const merged = mergeFileFinal(previous, child)
        const before = coverageRates(previous)
        const after = coverageRates(merged)
        if (
          after.statements > before.statements ||
          after.functions > before.functions ||
          after.branches > before.branches
        ) {
          tier[key] = merged
        }
      } catch {
        tier[key] = mergeExactCoverageLocations(
          normalizeCoverageLocations(previous),
          normalizeCoverageLocations(child),
        )
      }
    }
  }
}

function hasHits(entry: CoverageFileFinal): boolean {
  return (
    Object.values(entry.s ?? {}).some(hits => hits > 0) ||
    Object.values(entry.f ?? {}).some(hits => hits > 0) ||
    Object.values(entry.b ?? {}).some(arms => arms.some(hits => hits > 0))
  )
}

function preservesHits(
  inProcess: CoverageFileFinal,
  aligned: CoverageFileFinal,
): boolean {
  for (const metric of ['s', 'f'] as const) {
    for (const [id, hits] of Object.entries(inProcess[metric] ?? {})) {
      if (hits > 0 && !(aligned[metric]?.[id]! > 0)) {
        return false
      }
    }
  }
  for (const [id, arms] of Object.entries(inProcess.b ?? {})) {
    if (
      arms.some((hits, index) => hits > 0 && !(aligned.b?.[id]?.[index]! > 0))
    ) {
      return false
    }
  }

  return true
}

// How many hit counts in the list are non-zero — a count > 0 is "covered".
function countCoveredHits(hits: readonly number[]): number {
  let covered = 0
  for (let i = 0, { length } = hits; i < length; i += 1) {
    if (hits[i]! > 0) {
      covered += 1
    }
  }
  return covered
}

// The merged entry for ONE file plus the per-metric totals it contributes to
// the aggregate. Kept together because the totals are derived from the very
// counters the merge produces, so splitting them would walk the maps twice.
export interface CoverageFileTally {
  coveredBranches: number
  coveredFunctions: number
  coveredLines: number
  coveredStatements: number
  entry: CoverageFileFinal
  totalBranches: number
  totalFunctions: number
  totalLines: number
  totalStatements: number
}

// Max-hit merge one file's main and isolated entries and tally what it adds to
// the aggregate. Lines are counted as the DISTINCT start lines in the merged
// statement map, because several statements share a line and counting them
// per-statement would inflate the line total.
export function tallyMergedFile(
  main: CoverageFileFinal | undefined,
  iso: CoverageFileFinal | undefined,
): CoverageFileTally {
  if (main && iso) {
    iso = alignCoverage(main, iso)
  }
  const statementMap = { ...main?.statementMap, ...iso?.statementMap }
  const mergedS = maxHitCounterUnion(main?.s, iso?.s)
  const mergedB = maxHitBranchUnion(main?.b, iso?.b)
  const mergedF = maxHitCounterUnion(main?.f, iso?.f)

  let totalBranches = 0
  let coveredBranches = 0
  const branchArms = Object.values(mergedB)
  for (let i = 0, { length } = branchArms; i < length; i += 1) {
    const arms = branchArms[i]!
    totalBranches += arms.length
    coveredBranches += countCoveredHits(arms)
  }

  const lineSet = new Set<number>()
  const coveredLineSet = new Set<number>()
  const stmtEntries = Object.entries(statementMap)
  for (let i = 0, { length } = stmtEntries; i < length; i += 1) {
    const stmtEntry = stmtEntries[i]!
    const line = stmtEntry[1].start.line
    lineSet.add(line)
    if ((mergedS[stmtEntry[0]] ?? 0) > 0) {
      coveredLineSet.add(line)
    }
  }

  return {
    coveredBranches,
    coveredFunctions: countCoveredHits(Object.values(mergedF)),
    coveredLines: coveredLineSet.size,
    coveredStatements: countCoveredHits(Object.values(mergedS)),
    // Each tier's non-counter fields (fnMap/branchMap/path) survive via spread;
    // the counters and statementMap are overridden with the max-hit union.
    entry: {
      ...iso,
      ...main,
      b: mergedB,
      f: mergedF,
      s: mergedS,
      statementMap,
    },
    totalBranches,
    totalFunctions: Object.keys(mergedF).length,
    totalLines: lineSet.size,
    totalStatements: Object.keys(mergedS).length,
  }
}

// Read one tier's coverage-final.json. A MISSING file is the ordinary "this
// tier did not run" case and reads as undefined without a warning; any other
// read or parse failure IS warned about, because it means the tier produced a
// report that cannot be counted, which would silently narrow the aggregate.
async function readTierCoverageReport(
  reportPath: string,
  logger: CoverageMergeLogger,
): Promise<Record<string, CoverageFileFinal> | undefined> {
  try {
    return JSON.parse(await fs.readFile(reportPath, 'utf8')) as Record<
      string,
      CoverageFileFinal
    >
  } catch (e) {
    const err = e as NodeJS.ErrnoException | null
    if (err?.code !== 'ENOENT') {
      logger.warn(`Failed to read ${reportPath}: ${err?.message}`)
    }
    return undefined
  }
}

// Merge coverage-final.json from the main and isolated suites using a
// max-hit-count strategy. Returns aggregate percentages, or undefined when
// neither report exists.
export async function mergeCoverageFinal(config: {
  rootPath: string
  reportDir?: string | undefined
  logger: CoverageMergeLogger
  expectedTiers?: readonly string[] | undefined
}): Promise<AggregateCoverage | undefined> {
  const { expectedTiers, logger, rootPath } = {
    __proto__: null,
    ...config,
  } as typeof config
  // Preserve the runner's full/scoped coverage directory by default. Explicit
  // report directories let fixtures and external callers avoid ambient scope.
  const reportDir =
    config.reportDir ??
    path.join(
      rootPath,
      path.relative(REPO_ROOT, path.dirname(COVERAGE_FINAL_PATH)),
    )
  const mainFinalPath = path.join(
    reportDir,
    path.basename(COVERAGE_FINAL_MAIN_PATH),
  )
  const isolatedFinalPath = path.join(
    reportDir,
    path.basename(COVERAGE_FINAL_ISOLATED_PATH),
  )
  const childrenFinalPath = path.join(
    reportDir,
    path.basename(COVERAGE_FINAL_CHILDREN_PATH),
  )

  // An unreadable tier reads as undefined — a dropped (missing) tier is the
  // coverage false-green the strict-tier gate below catches.
  const mainReport = await readTierCoverageReport(mainFinalPath, logger)
  const isolatedReport = await readTierCoverageReport(isolatedFinalPath, logger)
  const mainFinal = mainReport ?? {}
  const isolatedFinal = isolatedReport ?? {}

  // Strict-tier gate (#213): every tier a caller says SHOULD have run must have
  // produced its coverage-final.json. A missing expected tier throws rather
  // than silently narrowing the aggregate. Opt-in — an empty `expectedTiers`
  // or omitting it, preserves the prior report-only behavior.
  if (expectedTiers?.length) {
    const present: Record<string, boolean> = {
      isolated: isolatedReport !== undefined,
      shared: mainReport !== undefined,
    }
    const missing = expectedTiers.filter(tier => !present[tier])
    if (missing.length) {
      throw new MissingTierCoverageError(missing)
    }
  }

  if (!Object.keys(mainFinal).length && !Object.keys(isolatedFinal).length) {
    return undefined
  }

  // Fold byte-identical template/live twins in each tier before the union so
  // mirrored source counts once (vowen-only; a member has no
  // template/base/universal keys and this no-ops).
  await foldTemplateTwins(mainFinal)
  await foldTemplateTwins(isolatedFinal)
  for (const [file, entry] of Object.entries(isolatedFinal)) {
    mainFinal[file] = mergeFileFinal(mainFinal[file], entry)
    delete isolatedFinal[file]
  }

  // Children tier, subprocess coverage: script entrypoints exercised via
  // spawn run outside the in-process V8 session, so the vitest tiers read them
  // as zero. cover/run.mts converts the raw NODE_V8_COVERAGE output to the children
  // tier's coverage-final.json; foldChildrenTier then (1) gap-fills files
  // absent in-process and (2) replaces a genuinely 0-executed in-process entry
  // a file imported by a test but run only in a subprocess, with the children
  // entry — the two reports segment statements incompatibly, so a per-id merge
  // is unsound; the children tier is the only truthful measurement for such
  // files. Bounded to 0-covered in-process entries, so it only ever RAISES.
  // Absent children file → tier skipped silently, the capture is best-effort.
  const childrenFinal = await readTierCoverageReport(childrenFinalPath, logger)
  if (childrenFinal) {
    await foldTemplateTwins(childrenFinal)
    foldChildrenTier(mainFinal, isolatedFinal, childrenFinal)
    await foldSourceFunctionHits(mainFinal, isolatedFinal, childrenFinal)
  }

  const allFiles = [
    ...new Set([...Object.keys(mainFinal), ...Object.keys(isolatedFinal)]),
  ]
  let totalStatements = 0
  let coveredStatements = 0
  let totalBranches = 0
  let coveredBranches = 0
  let totalFunctions = 0
  let coveredFunctions = 0
  let totalLines = 0
  let coveredLines = 0
  // Assemble the merged per-file report as we tally so the runner can persist a
  // combined coverage-final.json alongside the summary.
  const mergedReport: Record<string, CoverageFileFinal> = {}

  for (let fi = 0, { length: flen } = allFiles; fi < flen; fi += 1) {
    const file = allFiles[fi]!
    const tally = tallyMergedFile(mainFinal[file], isolatedFinal[file])
    totalStatements += tally.totalStatements
    coveredStatements += tally.coveredStatements
    totalBranches += tally.totalBranches
    coveredBranches += tally.coveredBranches
    totalFunctions += tally.totalFunctions
    coveredFunctions += tally.coveredFunctions
    totalLines += tally.totalLines
    coveredLines += tally.coveredLines
    mergedReport[file] = tally.entry
  }

  const aggregate: AggregateCoverage = {
    branches: pct(coveredBranches, totalBranches),
    coveredLines,
    files: mergedReport,
    functions: pct(coveredFunctions, totalFunctions),
    lines: pct(coveredLines, totalLines),
    statements: pct(coveredStatements, totalStatements),
    totalLines,
    totalStatements,
  }

  // Persist the combined report + json-summary at the coverage-home root
  // (explicit or re-anchored on rootPath). The badge + release gate read the summary from
  // COVERAGE_SUMMARY_PATH; COVERAGE_FINAL_PATH is the folded istanbul report.
  const finalOutPath = path.join(reportDir, path.basename(COVERAGE_FINAL_PATH))
  const summaryOutPath = path.join(
    reportDir,
    path.basename(COVERAGE_SUMMARY_PATH),
  )
  await fs.mkdir(path.dirname(finalOutPath), { recursive: true })
  await fs.writeFile(finalOutPath, JSON.stringify(mergedReport))
  await fs.writeFile(
    summaryOutPath,
    JSON.stringify({
      total: {
        branches: { pct: Number.parseFloat(aggregate.branches) },
        functions: { pct: Number.parseFloat(aggregate.functions) },
        lines: { pct: Number.parseFloat(aggregate.lines) },
        statements: { pct: Number.parseFloat(aggregate.statements) },
      },
    }),
  )

  return aggregate
}
