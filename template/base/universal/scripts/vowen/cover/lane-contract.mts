import type { CoverageBudgetPolicy } from './budget-allowances.mts'
/*
 * Shared native coverage contract. Missing required tools and missing coverage
 * are failures. Instrumented execution spends a repository-wide lane ledger;
 * preparation and profile conversion are reported separately.
 */

import { parseLcov } from './runner.mts'
import path from 'node:path'
import { realpathSync } from 'node:fs'
import type { LcovFileCoverage } from './runner.mts'

/**
 * A line-coverage roll-up. `pct` is a fixed-2 STRING ('87.50'), matching
 * `AggregateCoverage` in ../util/coverage-merge.mts, so a native lane's number
 * reaches the reporter in the same shape the JS lanes produce and nothing
 * downstream has to reformat it.
 */
export interface LineCoverage {
  covered: number
  total: number
  pct: string
}

export type NativeLaneId = 'rust' | 'go' | 'cpp'

export type LaneCapability = 'cargo' | 'go' | 'cpp'

/**
 * The capabilities that own a native lane, in RUN order — cargo, go, cpp — not
 * alphabetical order. The registry's dispatch and `readRepoCapabilities` both
 * iterate this one array, so a repo declaring all three always reports its
 * lanes in the same sequence and two runs stay diffable.
 *
 * This deliberately mirrors `VALID_CAPABILITIES` in
 * scripts/repo/commit-cascade/repo-shape.mts rather than importing it: a
 * keel script cannot depend on a repo-owned module. The unit test imports both
 * and asserts they agree, which is what keeps the copy honest.
 */
export const LANE_CAPABILITIES: readonly LaneCapability[] = [
  'cargo',
  'go',
  'cpp',
]

export interface LaneCommandResult {
  timedOut?: boolean | undefined
  exitCode: number
  stdout: string
  stderr: string
}

/**
 * The injected spawn. A lane takes its runner from the run context instead of
 * importing a spawn helper directly, so a test drives the tool-absent,
 * measured, and measured-nothing branches without cargo, go, or a C++ compiler
 * on the machine.
 */
export interface LaneCommandRunner {
  (
    cmd: string,
    args: string[],
    config: {
      cwd: string
      env?: NodeJS.ProcessEnv | undefined
      timeoutMs?: number | undefined
    },
  ): Promise<LaneCommandResult>
}

export interface LaneLogger {
  error(m: string): void
  warn(m: string): void
  log(m: string): void
}

export interface LaneRunContext {
  budgetPolicy?: CoverageBudgetPolicy | undefined
  spentMs?: Partial<Record<'fast' | 'mid' | 'slow', number>> | undefined
  speedLane?: 'fast' | 'mid' | 'slow' | undefined
  now?: (() => number) | undefined
  paths: readonly string[]
  repoRoot: string
  scratchDir: string
  detailDir: string
  runner: LaneCommandRunner
  logger: LaneLogger
}

export interface LaneResult {
  timing?: NativeTiming | undefined
  laneId: NativeLaneId
  // The capability that activated this lane. Carried on the RESULT, not looked
  // up from the registry, so the persisted lane-summary artifact can name the
  // declaration a row answers for without importing ./lanes.mts.
  capability: LaneCapability
  measured: boolean
  skippedReason: string | undefined
  summary: LineCoverage | undefined
  detailPath: string | undefined
  exitCode: number
}

export interface NativeTiming {
  preparationWallMs: number
  reportWallMs: number
  executions: Array<{
    lane: 'fast' | 'mid' | 'slow'
    budgetMs: number
    wallMs: number
    executors: number
    timedOut: boolean
    tests?: { passed: number; failed: number; total: number } | undefined
  }>
  roots: Array<{ root: string; total: number; report: string }>
}

export interface CoverageLane {
  id: NativeLaneId
  capability: LaneCapability
  /**
   * The declared paths this lane covers for the given parsed
   * keel.json, or `undefined` when the repo declares nothing for
   * the lane's capability. Undefined means "not this repo's concern"; an empty
   * array means the repo declared the capability and gave it nowhere to look,
   * which the registry treats as nothing to measure.
   */
  appliesTo(repoConfig: unknown): string[] | undefined
  run(ctx: LaneRunContext): Promise<LaneResult>
}

/**
 * The top-level `capabilities` map of a parsed keel.json, reduced
 * to the capabilities that own a native lane.
 *
 * Tolerant by design — an absent, non-object, or array `capabilities` yields
 * `{}`, an unknown key is ignored, and a non-string glob entry is dropped. This
 * is the READ path, and the WRITE path already fails loud: commit-cascade's
 * config validator rejects a bad capability key or a non-string glob before it
 * can land. Duplicating that error here would report the same defect twice, at
 * a point where nothing can be fixed.
 *
 * A capability declared with an EMPTY array is kept as an empty array rather
 * than dropped, so a caller can tell "declared nothing" apart from "never
 * declared" — the coverage-lanes-are-wired check flags the former.
 */
export function readRepoCapabilities(
  repoConfig: unknown,
): Partial<Record<LaneCapability, string[]>> {
  const out: Partial<Record<LaneCapability, string[]>> = {}
  if (
    !repoConfig ||
    typeof repoConfig !== 'object' ||
    Array.isArray(repoConfig)
  ) {
    return out
  }
  const raw = (repoConfig as { capabilities?: unknown | undefined })
    .capabilities
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return out
  }
  const declared = raw as Record<string, unknown>
  // Iterate the KNOWN capabilities rather than the config's own keys: that is
  // what makes an unknown key a no-op here, and it fixes the output order to
  // LANE_CAPABILITIES regardless of how the JSON was written.
  for (let i = 0, { length } = LANE_CAPABILITIES; i < length; i += 1) {
    const capability = LANE_CAPABILITIES[i]!
    const rawGlobs = declared[capability]
    if (!Array.isArray(rawGlobs)) {
      continue
    }
    const globs: string[] = []
    for (let j = 0, { length: globCount } = rawGlobs; j < globCount; j += 1) {
      const glob: unknown = rawGlobs[j]
      if (typeof glob === 'string') {
        globs.push(glob)
      }
    }
    out[capability] = globs
  }
  return out
}

/**
 * Fold parsed lcov records into a line-coverage roll-up. `total` is the line
 * DENOMINATOR, and zero is the collected-nothing signal every lane gates on —
 * see outcome 3 in the file header.
 */
export function lineCoverageFromLcov(files: LcovFileCoverage[]): LineCoverage {
  let covered = 0
  let total = 0
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    covered += file.linesHit
    total += file.linesTotal
  }
  return {
    covered,
    pct: total === 0 ? '0.00' : ((covered / total) * 100).toFixed(2),
    total,
  }
}

/**
 * The same fold, straight from lcov TEXT. All three native lanes read an lcov
 * file off disk, so the parse-then-fold pair lives here once instead of in each
 * lane. `repoRoot` anchors the relative paths lcov records.
 */
export function lineCoverageFromLcovText(
  lcovText: string,
  repoRoot: string,
): LineCoverage {
  return lineCoverageFromLcov(parseLcov(lcovText, repoRoot))
}

/**
 * Evidence for a declared root must name source inside that root.
 */
export function lineCoverageForRoot(
  text: string,
  repoRoot: string,
  root: string,
): LineCoverage {
  const canonicalRepo = canonicalPath(repoRoot)
  const absoluteRoot = canonicalPath(path.resolve(canonicalRepo, root))
  const files = parseLcov(text, canonicalRepo).filter(file => {
    const relative = path.relative(
      absoluteRoot,
      canonicalPath(path.resolve(canonicalRepo, file.file)),
    )
    return (
      relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative)
    )
  })
  return lineCoverageFromLcov(files)
}

function canonicalPath(filename: string): string {
  try {
    return realpathSync(filename)
  } catch {
    return path.resolve(filename)
  }
}

/**
 * The message for a lane that ran and measured nothing while its capability
 * declared paths. Generalized from `describeEmptyCollection` in ./bun-lane.mts
 * so every lane reports this failure identically. Four ingredients, in order:
 * What / Where / Saw vs. wanted / Fix.
 */
export function describeLaneMeasuredNothing(
  laneId: NativeLaneId,
  where: string,
  reason: 'missing' | 'empty' | 'no-lines',
): string {
  const saw = {
    empty: 'the coverage report exists but holds no file records',
    missing: 'no coverage report was written',
    'no-lines':
      'the coverage report holds file records but zero measurable lines',
  }[reason]
  return [
    `The ${laneId} coverage lane collected nothing.`,
    `  Where: ${where}`,
    `  Saw:   ${saw}; wanted at least one file with measurable lines.`,
    `  Fix:   this repo DECLARES the ${laneId} lane's capability, so measuring`,
    '         nothing is a real failure rather than an empty repo. Check that the',
    '         declared paths still hold source, that the tests actually load it,',
    '         and that the coverage tool ran — then re-run the lane.',
  ].join('\n')
}

/**
 * The `skippedReason` for a lane whose tool is not installed. An EXPLICIT skip:
 * the caller prints this line, so the lane reads as skipped rather than passing
 * with no measurement behind it.
 */
export function describeLaneToolAbsent(
  laneId: NativeLaneId,
  tool: string,
  installHint: string,
): string {
  return `${laneId} lane skipped: ${tool} not found — install via ${installHint}`
}
