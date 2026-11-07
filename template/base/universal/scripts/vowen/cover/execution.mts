import { getScriptArgs } from '../process/script-output.mts'
import { runCoverageCommand } from './command.mts'
import { resolveCoverageLauncher } from './launcher.mts'
import { createSuiteBudget, runInstrumentedLanes } from './lane-budget.mts'
import type { LaneTiming, SuiteBudget } from './lane-budget.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { COVERAGE_SCOPE } from './scope.mts'
import { coveragePassthroughArgs } from './options.mts'
import { sharedNodeModulesPnpmPath } from '../paths/util.mts'
/**
 * @file Coverage runner execution helpers — source-map build, run-plan
 *   resolution, suite spawning, live-actor/churn evidence, subprocess coverage
 *   conversion, and the heap-headroom re-exec. Internal implementation detail
 *   for scripts/vowen/cover/run.mts, which re-exports each helper under its
 *   public name (tests import them from cover/run.mts) — split out so
 *   cover/run.mts stays under the keel's file-size cap.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { strictDeleteSync } from '../fs/strict.mts'
import { globSync } from '@fleet/lib-stable/globs/match'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { sleep } from '@fleet/lib-stable/promises/timers'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import { withMirrorLockLiftedSync } from '../fs/mirror-lock.mts'
import type { CoverConfig, ResolvedSuite } from './discovery.mts'
import {
  coverConfigPath,
  readCoverConfig,
  resolveBuildEntry,
  resolveSuites,
} from './discovery.mts'
import {
  coverThresholdKeyErrors,
  DEFAULT_COVER_RUNNER,
  resolveCoverRunner,
} from './runner.mts'
import type { CoverRunnerId } from './runner.mts'
import { measureCoveragePhase, reportCoverageSuiteTiming } from './phases.mts'
import {
  COVERAGE_CHILDREN_RAW_DIR,
  COVERAGE_DIR,
  COVERAGE_FINAL_CHILDREN_PATH,
  COVERAGE_FINAL_ISOLATED_PATH,
  COVERAGE_FINAL_MAIN_PATH,
  COVERAGE_SCRATCH_DIR,
  COVERAGE_SCRATCH_VITEST_DIR,
  REPO_ROOT,
} from '../paths.mts'
import { resolveCoverageConfig } from '../../../.config/vowen/vitest.coverage.vowen.config.mts'
import type { EnvSnapshot, SuiteResult, TestSuitesResult } from './run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { readCoverageShardEmptyPartitions } from './shard/partitions.mts'

const rootPath = REPO_ROOT

const logger = getDefaultLogger()

// Run a command quietly, capturing stdout/stderr and never throwing — a
// non-zero exit becomes an exitCode in the returned result so callers can still
// parse coverage output. Replaces the old repo-local run-command helper with a
// direct lib-stable spawn so the runner is self-contained and cascade-portable.
export async function runQuietCommand(
  args: string[],
  config: {
    cwd: string
    env?: NodeJS.ProcessEnv | undefined
    timeoutMs?: number | undefined
    measure?: boolean | undefined
  },
): Promise<SuiteResult> {
  config = { __proto__: null, ...config } as typeof config
  try {
    const { command, args: commandArgs } = resolveCoverageLauncher(
      args,
      config.cwd,
    )
    const env = config.env ?? process.env
    const nodeBin = path.dirname(process.execPath)
    if (config.timeoutMs !== undefined || config.measure) {
      return await runCoverageCommand(command, commandArgs, {
        cwd: config.cwd,
        env: {
          ...env,
          PATH: [
            nodeBin,
            path.join(config.cwd, 'node_modules', '.bin'),
            env['PATH'],
          ]
            .filter(Boolean)
            .join(path.delimiter),
        },
        timeoutMs: config.timeoutMs,
      })
    }
    const result = await spawn(command, commandArgs, {
      cwd: config.cwd,
      env: {
        ...env,
        PATH: [
          nodeBin,
          path.join(config.cwd, 'node_modules', '.bin'),
          env['PATH'],
        ]
          .filter(Boolean)
          .join(path.delimiter),
      },
    })
    return {
      exitCode: result.code ?? 0,
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
    }
  } catch (e) {
    const err = e as Record<string, unknown>
    return {
      exitCode: 1,
      stdout: (err['stdout'] as string) || '',
      stderr: (err['stderr'] as string) || (err['message'] as string) || '',
    }
  }
}

// Move a vitest tier's throwaway scratch `coverage-final.json` to its flat
// per-tier path in COVERAGE_DIR. The next tier's `clean: true` wipes the scratch
// report, so each tier's result must be lifted out before the next runs. copy
// not rename, since scratch lives in os.tmpdir, possibly on another device.
// Returns whether a report was present to persist.
function persistScratchFinal(destPath: string, result: SuiteResult): boolean {
  const scratchFinal = path.join(
    COVERAGE_SCRATCH_VITEST_DIR,
    'coverage-final.json',
  )
  if (!existsSync(scratchFinal)) {
    result.exitCode ||= 1
    result.stderr += `\nCoverage report missing. Where: ${scratchFinal}. Saw: no fresh report; wanted coverage-final.json from this suite. Fix: inspect the test runner output and rerun coverage.\n`
    return false
  }
  mkdirSync(path.dirname(destPath), { recursive: true })
  withMirrorLockLiftedSync(destPath, () => copyFileSync(scratchFinal, destPath))
  safeDeleteSync(scratchFinal)
  return true
}

// Run the main suite and, when isolatedArgs is provided, the isolated suite.
// Returns individual results plus a combined view; isolatedResult is undefined
// when the repo ships no isolated suite.
export async function executeTestSuites(
  mainArgs: string[],
  isolatedArgs: string[] | undefined,
  options: {
    allowFilteredEmptySuites?: boolean | undefined
    budgetMs?: number | undefined
    lanes?: readonly TestLane[] | undefined
    suiteBudget?: SuiteBudget | undefined
    measure?: boolean | undefined
  } = {},
): Promise<TestSuitesResult> {
  const { budgetMs } = { __proto__: null, ...options } as typeof options
  // Subprocess coverage capture: the keel vitest setup bridges this variable
  // into NODE_V8_COVERAGE inside each worker (workers read it only at process
  // START, so they never dump their own coverage) and every node child the
  // tests spawn inherits it, writing raw V8 coverage here on exit. The AST converter folds
  // the raw dir after the suites finish (buildChildrenCoverageReport).
  // Wipe the whole transient scratch first (prior run's raw child dumps + tier
  // reports): the raw dir otherwise accumulates tens of thousands of files
  // (multiple GB) across runs, and the merge loads it all into memory at once —
  // a stale pile OOMs the process. children-raw is a SIBLING of the vitest
  // scratch subdir, so a tier's `clean: true` can't wipe it mid-accumulation.
  const deadline =
    budgetMs === undefined ? undefined : performance.now() + budgetMs
  const childRawDir = COVERAGE_CHILDREN_RAW_DIR
  safeDeleteSync(COVERAGE_SCRATCH_DIR, { recursive: true })
  mkdirSync(childRawDir, { recursive: true })
  mkdirSync(COVERAGE_DIR, { recursive: true })
  for (const entry of readdirSync(COVERAGE_DIR)) {
    // Matches flat final, per-tier final, and summary JSON reports.
    if (
      /^coverage-(?:final(?:[.-][^.]+(?:\.[^.]+)*)?|summary)\.json$/u.test(
        entry,
      )
    ) {
      strictDeleteSync(path.join(COVERAGE_DIR, entry), { base: COVERAGE_DIR })
    }
  }
  if (options.lanes) {
    const budget = options.suiteBudget ?? createSuiteBudget(rootPath, budgetMs!)
    const writeBudgetReport = (lanes: readonly LaneTiming[]): void => {
      writeFileSync(
        path.join(COVERAGE_DIR, 'test-budget-report.json'),
        JSON.stringify({
          version: 1,
          scope: COVERAGE_SCOPE ?? 'full',
          suiteBudgetMs: budget.totalMs,
          suiteWallMs: Object.values(budget.used).reduce(
            (sum, ms) => sum + ms,
            0,
          ),
          aggregateThresholdsEvaluated: !COVERAGE_SCOPE,
          nativeCoverageEvaluated: !COVERAGE_SCOPE,
          lanes,
        }),
      )
    }
    const result = await runInstrumentedLanes({
      root: rootPath,
      outputDir: COVERAGE_DIR,
      lanes: options.lanes,
      budget,
      mainArgs,
      isolatedArgs,
      allowFilteredEmptySuites: options.allowFilteredEmptySuites,
      emptyShardPartitions: readCoverageShardEmptyPartitions(),
      scratchFinal: path.join(
        COVERAGE_SCRATCH_VITEST_DIR,
        'coverage-final.json',
      ),
      onTimingsUpdated: writeBudgetReport,
      run: (args, lane, timeoutMs, suite) =>
        runQuietCommand(args, {
          cwd: rootPath,
          timeoutMs: budget.capacity
            ? Math.min(timeoutMs, budget.remainingRunMs())
            : deadline === undefined
              ? timeoutMs
              : Math.min(timeoutMs, Math.max(0, deadline - performance.now())),
          env: {
            ...process.env,
            COVERAGE: 'true',
            KEEL_LANE: lane,
            ...(getEnvValue('KEEL_COVER_SHARD_REPORT_DIR')
              ? { KEEL_COVER_SHARD_SUITE: suite }
              : {}),
            ...(COVERAGE_SCOPE ? { KEEL_COVER_LANE: COVERAGE_SCOPE } : {}),
            KEEL_CHILD_V8_COVERAGE_DIR: childRawDir,
          },
        }),
    })
    writeBudgetReport(result.lanes)
    return {
      mainResult: result.main,
      isolatedResult: result.isolated,
      combined: combineCoverageSuiteResults(result.main, result.isolated),
    }
  }
  const run = (args: string[]): Promise<SuiteResult> =>
    runQuietCommand(args, {
      cwd: rootPath,
      measure: options.measure,
      timeoutMs:
        deadline === undefined ? undefined : deadline - performance.now(),
      env: {
        ...process.env,
        COVERAGE: 'true',
        KEEL_CHILD_V8_COVERAGE_DIR: childRawDir,
      },
    })

  const mainResult = await measureCoveragePhase('vitest shared', () =>
    run(mainArgs),
  )
  reportCoverageSuiteTiming(mainResult.stdout)
  // Lift main's report out before the isolated tier's clean:true wipes it.
  persistScratchFinal(COVERAGE_FINAL_MAIN_PATH, mainResult)
  const isolatedResult =
    isolatedArgs && !mainResult.timedOut
      ? await measureCoveragePhase('vitest isolated', () => run(isolatedArgs))
      : undefined
  if (isolatedResult) {
    reportCoverageSuiteTiming(isolatedResult!.stdout)
    persistScratchFinal(COVERAGE_FINAL_ISOLATED_PATH, isolatedResult!)
  }

  return {
    combined: combineCoverageSuiteResults(mainResult, isolatedResult),
    isolatedResult,
    mainResult,
  }
}

export function combineCoverageSuiteResults(
  mainResult: SuiteResult,
  isolatedResult: SuiteResult | undefined,
): SuiteResult {
  const exitCode =
    mainResult.exitCode !== 0
      ? mainResult.exitCode
      : (isolatedResult?.exitCode ?? 0)

  const combined: SuiteResult = {
    exitCode,
    ...(mainResult.timedOut || isolatedResult?.timedOut
      ? { timedOut: true }
      : {}),
    stderr: mainResult.stderr + (isolatedResult?.stderr ?? ''),
    stdout: mainResult.stdout + (isolatedResult?.stdout ?? ''),
  }

  return combined
}

// Five coverage baselines were corrupted by concurrent activity before the
// evidence trail existed: a parallel session's live edits mid-run (73
// phantom failures), a mid-run `pnpm install` that transiently gutted module
// resolution (235 phantom import errors), and load-starved child spawns.
// The two helpers below make that churn VISIBLE: announce live foreign
// actors at startup, snapshot the install state, and stamp any failure
// with what changed during the run — a poisoned baseline names its
// poisoner instead of reading as 20+ regressions.
export function captureEnvSnapshot(): EnvSnapshot {
  const mtimeOf = (p: string): number => {
    try {
      return statSync(p).mtimeMs
    } catch {
      return 0
    }
  }
  return {
    lockfileMtimeMs: mtimeOf(path.join(rootPath, 'pnpm-lock.yaml')),
    pnpmDirMtimeMs: mtimeOf(sharedNodeModulesPnpmPath(rootPath)),
    startedAt: Date.now(),
  }
}

// Live foreign actors from the active-edits ledger (recorded by the
// active-edits-ledger hook): any actor whose last edit is within the
// window. cover/run.mts is not a session actor, so every live entry is
// "foreign" from the run's perspective.
export function collectLiveActorNotes(windowMs: number): string[] {
  const out: string[] = []
  try {
    const dir = path.join(rootPath, '.cache', 'keel', 'socket-active-edits')
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.json')) {
        continue
      }
      try {
        const parsed = JSON.parse(
          readFileSync(path.join(dir, entry), 'utf8'),
        ) as {
          actorId?: string | undefined
          paths?: Record<string, number> | undefined
          updatedAt?: number | undefined
        }
        const updatedAt = parsed.updatedAt ?? 0
        const age = Date.now() - updatedAt
        if (age > windowMs) {
          continue
        }
        const repoPaths = Object.keys(parsed.paths ?? {}).filter(p =>
          p.startsWith(rootPath),
        )
        out.push(
          `actor ${String(parsed.actorId).slice(0, 8)} last edited ${Math.round(age / 60_000)}min ago (${repoPaths.length} path(s) in this repo)`,
        )
      } catch {
        // Unreadable ledger entry — skip it.
      }
    }
  } catch {
    // No ledger dir — nothing to report.
  }
  return out
}

export function collectChurnNotes(snapshot: EnvSnapshot): string[] {
  const now = captureEnvSnapshot()
  const out: string[] = []
  if (now.lockfileMtimeMs !== snapshot.lockfileMtimeMs) {
    out.push('pnpm-lock.yaml CHANGED during the run (a concurrent install).')
  }
  if (pnpmDirChurned(snapshot, now)) {
    out.push(
      'node_modules/.pnpm CHANGED during the run — module resolution may have been transiently broken for spawned workers.',
    )
  }
  for (const line of collectLiveActorNotes(Date.now() - snapshot.startedAt)) {
    out.push(`live during the run: ${line}`)
  }
  return out
}

// Pure churn detection over a before/after install-state snapshot pair: TRUE
// when node_modules/.pnpm moved between the two. That directory turning over is
// the signal that a concurrent install re-linked deps mid-run, so module
// resolution may have been transiently broken for the spawned test workers — a
// failure observed across that window is inconclusive, not necessarily a
// regression.
export function pnpmDirChurned(
  before: EnvSnapshot,
  after: EnvSnapshot,
): boolean {
  return before.pnpmDirMtimeMs !== after.pnpmDirMtimeMs
}

/**
 * Count the raw v8 coverage dumps captured during the suites — the subprocess
 * children-raw dir plus the vitest tiers' raw `.tmp`. A positive count means
 * test workers/children DID execute and dumped v8 profiles, so a subsequently
 * empty merged report is a v8→istanbul conversion failure (a false-green
 * 0.00%), not a real 0% codebase. Best-effort per dir — a missing or unreadable
 * dir contributes nothing. Must be read BEFORE the conversion, which consumes
 * and deletes, the children-raw dir.
 */
export function countRawV8Profiles(
  dirs?: readonly string[] | undefined,
): number {
  let count = 0
  const searchDirs = dirs ?? [
    COVERAGE_CHILDREN_RAW_DIR,
    path.join(COVERAGE_SCRATCH_VITEST_DIR, '.tmp'),
  ]
  for (let i = 0, { length } = searchDirs; i < length; i += 1) {
    try {
      const entries = readdirSync(searchDirs[i]!)
      for (let j = 0, { length: elen } = entries; j < elen; j += 1) {
        if (entries[j]!.endsWith('.json')) {
          count += 1
        }
      }
    } catch {
      // Missing/unreadable dir — contributes nothing.
    }
  }
  return count
}

/**
 * How many files the coverage `include` set actually resolves to under
 * `repoRoot`.
 *
 * Zero is the load-bearing answer: it means the run had no JS surface to
 * measure, so an empty report is the correct result and not a conversion
 * failure. Negative patterns (`!src/external/**`) are passed through as
 * ignores, matching how the coverage provider reads them.
 */
export function countCoverableFiles(
  repoRoot: string,
  include: readonly string[],
): number {
  const positive = include.filter(g => !g.startsWith('!'))
  if (positive.length === 0) {
    return 0
  }
  const ignore = include.filter(g => g.startsWith('!')).map(g => g.slice(1))
  try {
    return globSync(positive, {
      cwd: repoRoot,
      ignore: [...ignore, '**/node_modules/**'],
    }).length
  } catch {
    // A malformed pattern is the config's problem, not this predicate's. Report
    // "there is a surface" so the loud conversion-failure path still applies
    // rather than silently downgrading a real failure to a skip.
    return 1
  }
}

export interface EmptyConversionDecision {
  // How many files the coverage `include` set actually resolves to. Zero means
  // there is no JS surface to measure, which is a SKIP rather than a failure.
  readonly coverableFileCount: number
  readonly hasMeasurableStatements: boolean
  readonly rawProfileCount: number
}

/**
 * TRUE = the coverage false-green: raw v8 profiles WERE captured but the
 * v8→istanbul conversion produced a report with no measurable statements. That
 * combination is a conversion failure (typically a mid-run node_modules/.pnpm
 * churn that transiently broke module resolution for the converter), NOT a real
 * 0% codebase. Precisely distinguished from the two sane 0-ish states so
 * neither false-alarms:
 *
 * - Genuine 0% covered: the merged report HAS statements (hasMeasurableStatements
 *   true), just none executed → returns false.
 * - Empty scope by capture: NO raw profiles were captured (rawProfileCount 0) →
 *   returns false.
 * - Empty scope by INCLUDE: profiles were captured, but the coverage `include`
 *   set resolves to no files, so there was never anything to attribute →
 *   returns false. This is the native-member shape. The keel default includes
 *   `src/**`, and a member whose code is Rust in `crates/` or Swift in `macos/`
 *   has no `src/` at all; its suites still run (they exercise cascaded keel
 *   code, which coverage excludes) so profiles appear, and calling that a
 *   conversion failure blocked `pnpm run cover` for every such member. The
 *   caller reports it as a named skip.
 */
export function isConversionEmptyDespiteProfiles(
  decision: EmptyConversionDecision,
): boolean {
  return (
    decision.rawProfileCount > 0 &&
    decision.coverableFileCount > 0 &&
    !decision.hasMeasurableStatements
  )
}

export interface EmptyConversionRetryDecision {
  readonly attempt: number
  readonly conversionEmpty: boolean
  readonly maxAttempts: number
}

/**
 * Retry when the conversion came back empty-despite-profiles and the attempt
 * budget is not yet spent. A re-run regenerates the raw v8 profiles AND
 * reconverts, which resolves a churn-corrupted conversion; an exhausted budget
 * stops the loop so the runner fails LOUD instead of spinning forever.
 * `attempt` is 1-based; `maxAttempts` is the shared run budget.
 */
export function shouldRetryForEmptyConversion(
  decision: EmptyConversionRetryDecision,
): boolean {
  return decision.conversionEmpty && decision.attempt < decision.maxAttempts
}

export interface ChurnRetryDecision {
  readonly attempt: number
  readonly churnedDuringRun: boolean
  readonly failed: boolean
  readonly failureOutput: string
  readonly maxAttempts: number
}

// Symptoms of a failure the churn CAUSED, as against a real regression that
// merely overlapped one. A parallel session's install swaps files under
// node_modules mid-run, which breaks module resolution and file reads — it does
// not turn a passing assertion into a failing one. Without this distinction a
// genuine red that happens to coincide with an install costs three full runs
// before it is reported (measured: a completed 429.9s unit suite discarded and
// restarted, pushing the wall clock past 600s).
const CHURN_FAILURE_PATTERNS: readonly RegExp[] = [
  /\bENOENT\b[^\n]*node_modules/i,
  /\bERR_MODULE_NOT_FOUND\b/,
  /\bERR_PNPM_[A-Z_]+\b/,
  /Cannot find (?:module|package)\b/i,
  /Failed to (?:load url|resolve (?:entry|import))\b/i,
]

// True when the suite output carries a churn fingerprint. Empty output counts
// as NOT attributable: a run that produced no diagnostic gives no evidence the
// churn broke it, and guessing costs a full re-run.
export function isChurnAttributableFailure(output: string): boolean {
  return CHURN_FAILURE_PATTERNS.some(re => re.test(output))
}

// Pure retry decision for a cover suite run. Retry ONLY when the suite failed
// AND that run overlapped concurrent node_modules/.pnpm churn (the failure is
// inconclusive) AND the attempt budget is not yet spent. A churn-free failure
// is a genuine failure and is never retried; a passing run is never retried;
// and an exhausted budget stops the loop so a repo under sustained churn can't
// spin forever. `attempt` is 1-based; `maxAttempts` is the total run budget
// (initial run + retries).
export function shouldRetryForChurn(decision: ChurnRetryDecision): boolean {
  const { attempt, churnedDuringRun, failed, failureOutput, maxAttempts } =
    decision
  if (!failed || !churnedDuringRun) {
    return false
  }
  // Churn overlapping a run is not evidence the churn caused it. Require a
  // resolution-level fingerprint before throwing the whole run away.
  if (!isChurnAttributableFailure(failureOutput)) {
    return false
  }
  return attempt < maxAttempts
}

// Injected clock / mtime probe / sleep so the quiescence wait is unit-testable
// without real timing or a real filesystem.
export interface QuiescenceDeps {
  now: () => number
  pnpmDirMtimeMs: () => number
  sleep: (ms: number) => Promise<void>
}

export interface QuiescenceOptions {
  // The injected deps, in the bag rather than ahead of it. As a leading
  // optional param, a caller who wanted only timings had to write
  // `waitForPnpmQuiescence(undefined, {...})`, and two of them did.
  deps?: QuiescenceDeps | undefined
  maxWaitMs?: number | undefined
  quietMs?: number | undefined
  sampleMs?: number | undefined
}

// Production quiescence deps: real clock + sleep, real node_modules/.pnpm mtime.
function realQuiescenceDeps(): QuiescenceDeps {
  const pnpmDir = sharedNodeModulesPnpmPath(rootPath)
  return {
    now: () => Date.now(),
    pnpmDirMtimeMs: () => {
      try {
        return statSync(pnpmDir).mtimeMs
      } catch {
        return 0
      }
    },
    sleep: ms => sleep(ms),
  }
}

/**
 * Wait until node_modules/.pnpm has settled — its mtime unchanged for a
 * quiescence window — before a churn-inconclusive suite is re-run, so the retry
 * doesn't race a still-in-flight concurrent install. Samples the mtime every
 * `sampleMs`; each observed change resets the quiet timer. Returns TRUE once
 * the dir stays quiet for `quietMs`, or FALSE at the `maxWaitMs` cap. BOUNDED
 * by design: it never blocks forever, so a repo under sustained churn still
 * makes progress (the caller retries against a best-effort-settled tree, and an
 * exhausted attempt budget is still fatal).
 */
export async function waitForPnpmQuiescence(
  options?: QuiescenceOptions | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as QuiescenceOptions
  const deps = opts.deps ?? realQuiescenceDeps()
  const sampleMs = opts.sampleMs ?? 250
  const quietMs = opts.quietMs ?? 1000
  const maxWaitMs = opts.maxWaitMs ?? 15_000
  const start = deps.now()
  let lastMtime = deps.pnpmDirMtimeMs()
  let quietSince = deps.now()
  while (deps.now() - start < maxWaitMs) {
    // eslint-disable-next-line no-await-in-loop
    await deps.sleep(sampleMs)
    const mtime = deps.pnpmDirMtimeMs()
    if (mtime !== lastMtime) {
      lastMtime = mtime
      quietSince = deps.now()
      continue
    }
    if (deps.now() - quietSince >= quietMs) {
      return true
    }
  }
  return false
}

// Thrown when the subprocess coverage capture is PROVABLY incomplete at the
// drain timeout — the raw-fragment dir is still growing, or a fragment is
// truncated, a child was mid-write when read. Failing loud is deliberate:
// silently merging a partial capture under-reports the aggregate (a coverage
// false-red that flips on runner timing). See drainChildFragments.
export class IncompleteChildCaptureError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IncompleteChildCaptureError'
  }
}

// A raw NODE_V8_COVERAGE fragment is a complete JSON document; a file still
// being written parses as incomplete. Used by the drain to distinguish "still
// flushing" from "settled". Empty → not yet complete.
export function isCompleteJsonFragment(content: string): boolean {
  if (content.length === 0) {
    return false
  }
  try {
    JSON.parse(content)
    return true
  } catch {
    return false
  }
}

// Injected I/O + clock so the drain is unit-testable without real timing.
export interface DrainChildDeps {
  listFragments: () => string[]
  now: () => number
  readFragment: (name: string) => string
  sizeOf: (name: string) => number
  sleep: (ms: number) => Promise<void>
}

export interface DrainChildOptions {
  maxWaitMs?: number | undefined
  quietSamples?: number | undefined
  sampleMs?: number | undefined
}

interface FragmentSnapshot {
  count: number
  names: string[]
  totalSize: number
}

function snapshotFragments(deps: DrainChildDeps): FragmentSnapshot {
  const names = deps.listFragments()
  let totalSize = 0
  for (let i = 0, { length } = names; i < length; i += 1) {
    totalSize += deps.sizeOf(names[i]!)
  }
  return { count: names.length, names, totalSize }
}

function allFragmentsComplete(deps: DrainChildDeps, names: string[]): boolean {
  for (let i = 0, { length } = names; i < length; i += 1) {
    if (!isCompleteJsonFragment(deps.readFragment(names[i]!))) {
      return false
    }
  }
  return true
}

function fragmentsStable(a: FragmentSnapshot, b: FragmentSnapshot): boolean {
  return a.count === b.count && a.totalSize === b.totalSize
}

/**
 * Drain the raw child-fragment dir to a SETTLED state before the merge reads
 * it. A slower runner (CI, fewer cores) can reach the merge while a just-exited
 * child is still flushing its NODE_V8_COVERAGE file, so the merge captures a
 * VARIABLE subset — under-reporting the aggregate on runner timing alone. This
 * waits until the fragment set is stable (count + total size unchanged) AND
 * every fragment parses as complete JSON, across `quietSamples` consecutive
 * samples, hard-capped at `maxWaitMs`. Returns the settled fragment count.
 *
 * FAIL LOUD: if the cap is hit while the dir is STILL growing or a fragment is
 * truncated, throw IncompleteChildCaptureError rather than merge a partial —
 * never silently report a low aggregate. Conservative: if the final observed
 * state is stable + complete, just short of the quiet streak, it ACCEPTS
 * rather than false-red a genuinely settled dir.
 *
 * Honest limit: a child SIGKILLed on a test-timeout wrote no fragment at all,
 * so it can never be "waited for" here — those lines stay uncovered (a
 * test-budget issue, surfaced by the capture-count visibility, not this drain).
 */
export async function drainChildFragments(
  deps: DrainChildDeps,
  options?: DrainChildOptions | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options } as DrainChildOptions
  const sampleMs = opts.sampleMs ?? 250
  const quietSamples = opts.quietSamples ?? 3
  const maxWaitMs = opts.maxWaitMs ?? 10_000
  const start = deps.now()
  let prev = snapshotFragments(deps)
  let stableStreak = 0
  // The last observed sample's verdict — read at the cap so "still growing" is
  // decided by the final loop comparison (a post-loop re-snapshot would equal
  // `prev`, hiding growth). An empty dir is settled at count 0.
  let lastStable = true
  let lastComplete = allFragmentsComplete(deps, prev.names)
  while (deps.now() - start < maxWaitMs) {
    // eslint-disable-next-line no-await-in-loop
    await deps.sleep(sampleMs)
    const cur = snapshotFragments(deps)
    lastStable = fragmentsStable(prev, cur)
    lastComplete = allFragmentsComplete(deps, cur.names)
    if (lastStable && lastComplete) {
      stableStreak += 1
      if (stableStreak >= quietSamples) {
        return cur.count
      }
    } else {
      stableStreak = 0
    }
    prev = cur
  }
  // Cap hit — fail only on PROVABLE incompleteness (conservative).
  if (!lastComplete) {
    throw new IncompleteChildCaptureError(
      `subprocess coverage capture incomplete: truncated fragment(s) after ${maxWaitMs}ms drain`,
    )
  }
  if (!lastStable) {
    throw new IncompleteChildCaptureError(
      `subprocess coverage capture incomplete: raw fragment dir still growing after ${maxWaitMs}ms drain`,
    )
  }
  // Stable + complete at the cap, just short of the quiet streak — accept it
  // rather than false-red a genuinely settled capture.
  return prev.count
}

// Production drain deps: real fs against the raw dir, real clock + sleep.
function realDrainDeps(rawDir: string): DrainChildDeps {
  return {
    listFragments: () => readdirSync(rawDir).filter(f => f.endsWith('.json')),
    now: () => Date.now(),
    readFragment: name => {
      try {
        return readFileSync(path.join(rawDir, name), 'utf8')
      } catch {
        return ''
      }
    },
    sizeOf: name => {
      try {
        return statSync(path.join(rawDir, name)).size
      } catch {
        return 0
      }
    },
    sleep: ms => sleep(ms),
  }
}

/**
 * Convert completed Node subprocess captures with Vitest's AST converter.
 * Keep raw fragments when conversion fails so the failure remains inspectable.
 */
export async function buildChildrenCoverageReport(): Promise<boolean> {
  const rawDir = COVERAGE_CHILDREN_RAW_DIR
  // Drain the raw dir to a settled capture BEFORE reading it, so a slow runner
  // doesn't merge while children are still flushing (fail-loud if the capture
  // is provably incomplete). Skipped when the dir doesn't exist yet.
  if (existsSync(rawDir)) {
    await drainChildFragments(realDrainDeps(rawDir))
  }
  const rawFiles = existsSync(rawDir)
    ? readdirSync(rawDir).filter(f => f.endsWith('.json'))
    : []
  debugNs(
    'keel:cover',
    `Subprocess coverage: captured ${rawFiles.length} raw child fragment(s).`,
  )
  if (rawFiles.length === 0) {
    return false
  }
  const { convertChildCoverage } = await import('../util/coverage-children.mts')
  const coverageShape = resolveCoverageConfig()
  const report = await convertChildCoverage({
    rawDir,
    root: rootPath,
    include: coverageShape.include,
    exclude: coverageShape.exclude,
    ignoreClassMethods: coverageShape.ignoreClassMethods,
  })
  mkdirSync(path.dirname(COVERAGE_FINAL_CHILDREN_PATH), { recursive: true })
  withMirrorLockLiftedSync(COVERAGE_FINAL_CHILDREN_PATH, () =>
    writeFileSync(COVERAGE_FINAL_CHILDREN_PATH, JSON.stringify(report)),
  )
  safeDeleteSync(rawDir, { recursive: true })
  debugNs(
    'keel:cover',
    `Merged subprocess coverage from ${rawFiles.length} spawned child process(es).`,
  )
  return true
}

// Build with source maps for coverage, repos that ship a build entry, so v8
// coverage maps back to original sources; repos with no build entry are
// instrumented directly. Returns whether the build failed.
export async function buildWithSourceMaps(repoRoot: string): Promise<boolean> {
  const buildEntry = resolveBuildEntry(repoRoot)
  if (!buildEntry) {
    debugNs(
      'keel:cover',
      'No build entry (scripts/build.mts | bundle.mts) — instrumenting sources directly.',
    )
    return false
  }
  debugNs('keel:cover', 'Building with source maps for coverage…')
  const buildResult = await spawn(process.execPath, [buildEntry], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      COVERAGE: 'true',
    },
  })
  const buildFailed = buildResult.code !== 0
  if (buildFailed) {
    logger.error('Build with source maps failed')
    process.exitCode = 1
  }
  return buildFailed
}

export interface RunPlan {
  // Where the cover config was read from, so an error can name the file the
  // operator must edit. Undefined when the repo declares no config.
  configPath: string | undefined
  coverConfig: CoverConfig
  isolatedVitestArgs: string[] | undefined
  mainVitestArgs: string[]
  // The operator's own argv, forwarded to whichever runner runs.
  passthroughArgs: string[]
  // Fatal cover-config problems, both runners. An unrecognized `cover.runner`
  // and an unrecognized threshold metric name both land here: each parses fine
  // and is then ignored, which turns a configured gate into no gate while the
  // run still reports success.
  configErrors: string[]
  // The declared test runner. `vitest` unless the repo says otherwise; an
  // unrecognized declaration surfaces in `configErrors` instead of silently
  // falling back, which would run a vitest gate over a bun repo and measure
  // nothing.
  runner: CoverRunnerId
  typeCoverageArgs: string[]
}

// Resolve the repo's cover config (the `cover` section of keel.json),
// its resolved suites, and the vitest
// argv for each — threading a suite's per-run --exclude globs (so a test that
// exercises another package is skipped in this repo's coverage run).
export function resolveRunPlan(repoRoot: string): RunPlan {
  const passthroughArgs = coveragePassthroughArgs(getScriptArgs())

  const coverConfig = readCoverConfig(repoRoot)
  const configPath = coverConfigPath(repoRoot)
  const resolvedRunner = resolveCoverRunner(
    coverConfig.runner,
    configPath ?? '<no keel.json>',
  )
  const runner =
    'runner' in resolvedRunner ? resolvedRunner.runner : DEFAULT_COVER_RUNNER
  const configErrors = [
    ...('error' in resolvedRunner ? [resolvedRunner.error] : []),
    ...coverThresholdKeyErrors(
      coverConfig,
      configPath ?? '<no keel.json>',
    ),
  ]
  const suites = resolveSuites(repoRoot, coverConfig)
  const explicitConfig = passthroughArgs.some(
    arg =>
      arg === '--config' ||
      arg.startsWith('--config=') ||
      arg === '-c' ||
      arg.startsWith('-c='),
  )

  const suiteVitestArgs = (suite: ResolvedSuite): string[] => [
    'exec',
    'vitest',
    'run',
    ...(suite.config && !explicitConfig ? ['--config', suite.config] : []),
    '--coverage',
    ...suite.runExclude.flatMap(glob => ['--exclude', glob]),
    ...passthroughArgs,
  ]

  const sharedSuite = suites.find(s => s.name === 'shared')
  const isolatedSuite = suites.find(s => s.name === 'isolated')
  const mainVitestArgs = sharedSuite
    ? suiteVitestArgs(sharedSuite)
    : ['exec', 'vitest', 'run', '--coverage', ...passthroughArgs]
  const isolatedVitestArgs = isolatedSuite
    ? suiteVitestArgs(isolatedSuite)
    : undefined

  return {
    configPath,
    coverConfig,
    isolatedVitestArgs,
    mainVitestArgs,
    configErrors,
    passthroughArgs,
    runner,
    typeCoverageArgs: ['run', 'cover:types'],
  }
}

// The coverage merge holds every workspace project's coverage-final.json in
// memory at once; across a large workspace that exceeds node's default old-space
// ceiling and the parent process OOMs mid-merge (observed near 4 GB). Re-exec
// once with a raised heap — 75% of host RAM, floored at 4 GB, capped at 8 GB —
// before any work. The env guard prevents a re-exec loop; an already-raised
// --max-old-space-size (execArgv or NODE_OPTIONS) is left as the operator set it.
const HEAP_ELEVATED_ENV = 'KEEL_COVER_HEAP_ELEVATED'
export function reexecWithHeapHeadroom(entryPath: string): void {
  if (getEnvValue(HEAP_ELEVATED_ENV)) {
    return
  }
  const alreadyRaised = [
    ...process.execArgv,
    ...(getEnvValue('NODE_OPTIONS') ?? '').split(/\s+/),
  ].some(arg => arg.startsWith('--max-old-space-size'))
  if (alreadyRaised) {
    return
  }
  const totalMb = Math.floor(os.totalmem() / (1024 * 1024))
  const heapMb = Math.max(4096, Math.min(8192, Math.floor(totalMb * 0.75)))
  const result = spawnSync(
    process.execPath,
    [`--max-old-space-size=${heapMb}`, entryPath, ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, [HEAP_ELEVATED_ENV]: '1' } },
  )
  process.exit(result.status ?? 1)
}
