import type { CoverageBudgetPolicy } from './budget-allowances.mts'
/*
 * @file The bun coverage lane — the effectful half of the runner pair. Runs
 *   `bun test --coverage` with an lcov reporter, folds the result into the
 *   keel's `AggregateCoverage`, persists the `coverage-summary.json` the badge
 *   pipeline reads, and applies the thresholds ITSELF.
 *   The keel applies the thresholds rather than delegating to the runner
 *   because bun's own `coverageThreshold` silently ignores singular keys:
 *   `{ line = 0.99 }` parses without error and exits 0 at 50% coverage, while
 *   `{ lines = 0.99 }` exits 1. A gate a typo can disable is not a gate. Every
 *   pure decision this lane makes lives in ./runner.mts; this module only does
 *   the I/O.
 *   Acceptance property, the reason the lane exists: a coverage gate must never
 *   report success while measuring nothing. Three ways that is held —
 *
 *   1. A real run over measured files exits 0.
 *   2. Fast coverage must measure source. Auxiliary lanes may execute tests
 *      outside the measured source when Bun reports passing tests.
 *   3. A threshold breach exits 1, aggregate or per-file.
 */

import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { laneBudgetMs } from '../constants/test-budget.mts'
import { readDeclaredLanes } from './lane-budget.mts'
import type { TestLane } from '../constants/test-budget.mts'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import {
  aggregateFromLcov,
  buildBunCoverageArgs,
  coverRunnerLimitations,
  lcovToIstanbulSummary,
  parseLcov,
  perFileThresholdFailures,
} from './runner.mts'
import type { LcovFileCoverage } from './runner.mts'
import type { CoverConfig } from './discovery.mts'
import type { AggregateCoverage } from '../util/coverage-merge.mts'

const logger = getDefaultLogger()

export interface BunLaneResult {
  notApplicable?: boolean | undefined
  wallMs?: number | undefined
  budgetMs?: number | undefined
  timedOut?: boolean | undefined
  tests?: { passed: number; failed: number; total: number } | undefined
  aggregate: AggregateCoverage | undefined
  exitCode: number
  files: LcovFileCoverage[]
}

export interface BunLaneRunner {
  (
    args: string[],
    options: { timeoutMs: number },
  ): Promise<{
    exitCode: number
    timedOut?: boolean | undefined
    stdout?: string | undefined
    stderr?: string | undefined
  }>
}

/**
 * The message for a run that measured nothing. This is the false-green the
 * whole lane exists to prevent, so it names what was missing rather than
 * reporting 0.00% and exiting 0.
 */
export function describeEmptyCollection(
  lcovPath: string,
  reason: 'empty' | 'missing' | 'no-lines',
): string {
  const saw = {
    empty: 'the lcov report exists but holds no file records',
    missing: 'no lcov report was written',
    'no-lines': 'the lcov report holds file records but zero measurable lines',
  }[reason]
  return [
    'Coverage collected nothing.',
    `  Where: ${lcovPath}`,
    `  Saw:   ${saw}; wanted at least one file with measurable lines.`,
    '  Fix:   check that the test run actually loaded the source under test —',
    '         a `coveragePathIgnorePatterns` that matches everything, a test',
    '         suite that imports nothing, or a failed run all land here. Run',
    '         the suite directly to see its output, then re-run coverage.',
  ].join('\n')
}

function selectBunTests(
  cfg: Parameters<typeof runBunCoverageLane>[0],
  lane: TestLane,
  budgetMs: number,
): {
  selectedFiles?: string[] | undefined
  result?: BunLaneResult | undefined
} {
  const declared = readDeclaredLanes(cfg.repoRoot)
  let selectedFiles: string[] = []
  if (lane !== 'fast' || declared.fast !== undefined) {
    const patterns = declared[lane] ?? []
    if (patterns.length === 0 && lane !== 'fast') {
      writeThroughMirrorLock(
        path.join(cfg.coverageDir, 'bun-lane-timing.json'),
        `${JSON.stringify({ schemaVersion: 1, lane, budgetMs, wallMs: 0, status: 'notApplicable', tests: { passed: 0, failed: 0, total: 0 }, artifacts: [] })}\n`,
      )
      return {
        result: {
          aggregate: undefined,
          exitCode: 0,
          files: [],
          notApplicable: true,
          budgetMs,
          wallMs: 0,
        },
      }
    }
    selectedFiles = [...globSync(patterns, { cwd: cfg.repoRoot })]
      .filter(file => statSync(path.join(cfg.repoRoot, file)).isFile())
      .map(file => `./${file}`)
    if (selectedFiles.length === 0) {
      logger.error(`Bun ${lane} coverage patterns matched no test files.`)
      return { result: { aggregate: undefined, exitCode: 1, files: [] } }
    }
  } else if ((declared.mid?.length ?? 0) + (declared.slow?.length ?? 0) > 0) {
    logger.error(
      'Bun fast coverage requires an explicit fast test partition when mid/slow patterns are configured.',
    )
    return { result: { aggregate: undefined, exitCode: 1, files: [] } }
  }
  return { selectedFiles }
}

async function executeBunTests(
  cfg: Parameters<typeof runBunCoverageLane>[0],
  lane: TestLane,
  budgetMs: number,
  selectedFiles: string[],
) {
  const startedAt = performance.now()
  const manifestPath = path.join(cfg.repoRoot, 'package.json')
  const manifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        scripts?: { test?: string | undefined } | undefined
      })
    : undefined
  const run = await cfg.runner(
    buildBunCoverageArgs({
      coverageDir: cfg.coverageDir,
      packageTestScript: manifest?.scripts?.test,
      passthroughArgs: [...(cfg.passthroughArgs ?? []), ...selectedFiles],
    }),
    { timeoutMs: budgetMs },
  )
  const wallMs = performance.now() - startedAt
  const timedOut = run.timedOut === true || wallMs > budgetMs
  const exitCode = timedOut && run.exitCode === 0 ? 1 : run.exitCode
  if (run.exitCode !== 0) {
    const output = [run.stdout, run.stderr].filter(Boolean).join('\n').trim()
    if (output) {
      logger.error(output)
    }
  }
  if (timedOut) {
    logger.error(
      `Bun ${lane} coverage exceeded ${budgetMs}ms (${Math.ceil(wallMs)}ms).`,
    )
  }
  return { __proto__: null, run, wallMs, timedOut, exitCode }
}

/**
 * Run the bun coverage lane end to end. `runner` is injected so a test drives
 * every branch — including the empty-collection and threshold-breach failures —
 * without spawning bun.
 */
function bunLaneBudget(
  lane: TestLane,
  config: {
    budgetPolicy?: CoverageBudgetPolicy | undefined
    budgetMs?: number | undefined
    runBudgetMs?: number | undefined
  },
): number {
  return Math.min(
    config.runBudgetMs ?? Infinity,
    config.budgetPolicy?.effectiveMs[lane] ??
      laneBudgetMs(lane, { configuredFast: config.budgetMs }),
  )
}

function readBunTestCounts(
  run: Awaited<ReturnType<BunLaneRunner>>,
): BunLaneResult['tests'] {
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
  // Start-of-line decimal count followed by Bun's literal pass label.
  const passed = /(?:^|\n)\s*(\d+) pass\b/u.exec(output)
  // Start-of-line decimal count followed by Bun's literal fail label.
  const failed = /(?:^|\n)\s*(\d+) fail\b/u.exec(output)
  return passed && failed
    ? {
        passed: Number(passed[1]),
        failed: Number(failed[1]),
        total: Number(passed[1]) + Number(failed[1]),
      }
    : undefined
}

function auxiliaryBunTestsPassed(
  lane: TestLane,
  result: {
    exitCode: number
    timedOut: boolean
    tests: BunLaneResult['tests']
  },
): boolean {
  return (
    lane !== 'fast' &&
    result.exitCode === 0 &&
    !result.timedOut &&
    result.tests !== undefined &&
    result.tests.passed > 0 &&
    result.tests.failed === 0
  )
}

function failEmptyBunCoverage(
  lcovPath: string,
  reason: Parameters<typeof describeEmptyCollection>[1],
  result: BunLaneResult,
): BunLaneResult {
  logger.error(describeEmptyCollection(lcovPath, reason))
  return { ...result, exitCode: result.exitCode || 1 }
}

export async function runBunCoverageLane(config: {
  budgetPolicy?: CoverageBudgetPolicy | undefined
  runBudgetMs?: number | undefined
  lane?: TestLane | undefined
  budgetMs?: number | undefined
  configPath: string
  coverConfig: CoverConfig
  coverageDir: string
  passthroughArgs?: readonly string[] | undefined
  repoRoot: string
  runner: BunLaneRunner
  summaryPath: string
}): Promise<BunLaneResult> {
  const cfg = { __proto__: null, ...config } as typeof config

  // Refuse a configuration this runner cannot honor BEFORE running anything —
  // a gate that quietly measures less than it claims is worse than no gate.
  const limitations = coverRunnerLimitations(
    'bun',
    cfg.coverConfig,
    cfg.configPath,
  )
  if (limitations.length > 0) {
    for (let i = 0, { length } = limitations; i < length; i += 1) {
      logger.error(limitations[i]!)
    }
    return { aggregate: undefined, exitCode: 1, files: [] }
  }

  mkdirSync(cfg.coverageDir, { recursive: true })
  const lcovPath = path.join(cfg.coverageDir, 'lcov.info')
  // A successful process that emits nothing cannot reuse yesterday's coverage.
  safeDeleteSync(lcovPath, { allowedDirs: [cfg.coverageDir] })
  safeDeleteSync(cfg.summaryPath, {
    allowedDirs: [path.dirname(cfg.summaryPath)],
  })
  const lane = cfg.lane ?? 'fast'
  const budgetMs = bunLaneBudget(lane, cfg)
  const selection = selectBunTests(cfg, lane, budgetMs)
  if (selection.result) {
    return selection.result
  }
  const selectedFiles = selection.selectedFiles ?? []
  const {
    run,
    wallMs,
    timedOut,
    exitCode: childExitCode,
  } = await executeBunTests(cfg, lane, budgetMs, selectedFiles)
  const exitCode = childExitCode
  const tests = readBunTestCounts(run)
  const auxiliaryTestsPassed = auxiliaryBunTestsPassed(lane, {
    exitCode,
    timedOut,
    tests,
  })
  const finish = (result: BunLaneResult): BunLaneResult => {
    writeThroughMirrorLock(
      path.join(cfg.coverageDir, 'bun-lane-timing.json'),
      stringifyWithFormatting(
        {
          schemaVersion: 1,
          lane,
          budgetMs,
          wallMs,
          status: timedOut
            ? 'timed-out'
            : result.exitCode === 0
              ? 'passed'
              : 'failed',
          tests,
          artifacts: { lcov: existsSync(lcovPath) ? lcovPath : undefined },
        },
        getDefaultFormatting(),
      ),
    )
    return { ...result, budgetMs, wallMs, timedOut, tests }
  }

  if (!existsSync(lcovPath)) {
    if (auxiliaryTestsPassed) {
      return finish({ aggregate: undefined, exitCode: 0, files: [] })
    }
    return finish(
      failEmptyBunCoverage(lcovPath, 'missing', {
        aggregate: undefined,
        exitCode,
        files: [],
      }),
    )
  }
  const files = parseLcov(readFileSync(lcovPath, 'utf8'), cfg.repoRoot)
  if (files.length === 0) {
    if (auxiliaryTestsPassed) {
      return finish({ aggregate: undefined, exitCode: 0, files })
    }
    return finish(
      failEmptyBunCoverage(lcovPath, 'empty', {
        aggregate: undefined,
        exitCode,
        files,
      }),
    )
  }
  const aggregate = aggregateFromLcov(files)
  if (aggregate.totalStatements === 0) {
    if (auxiliaryTestsPassed) {
      return finish({ aggregate: undefined, exitCode: 0, files })
    }
    return finish(
      failEmptyBunCoverage(lcovPath, 'no-lines', {
        aggregate,
        exitCode,
        files,
      }),
    )
  }

  // Persist the summary the badge pipeline reads, in the same istanbul shape
  // the vitest lane's merge writes, so the badge is runner-agnostic.
  mkdirSync(path.dirname(cfg.summaryPath), { recursive: true })
  writeThroughMirrorLock(
    cfg.summaryPath,
    `${JSON.stringify(lcovToIstanbulSummary(files), undefined, 2)}\n`,
  )

  const perFileFailures = perFileThresholdFailures(
    files,
    cfg.coverConfig.perFileThresholds,
  )
  if (perFileFailures.length > 0) {
    logger.warn(
      `::warning::Per-file coverage below floor: ${perFileFailures.join(', ')}`,
    )
  }

  return finish({ aggregate, exitCode, files })
}
