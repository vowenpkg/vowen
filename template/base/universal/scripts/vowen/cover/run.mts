#!/usr/bin/env node
/**
 * @file Collect code and type coverage and report threshold findings.
 */

// Imported FIRST: pins a per-run-unique KEEL_COVERAGE_SCRATCH_DIR into the env
// BEFORE paths.mts derives COVERAGE_SCRATCH_DIR from it, so concurrent cover
// runs can't wipe each other's scratch, the cover-gate wobble. Side-effect
import { getScriptArgs } from '../process/script-output.mts'
import './scratch-isolation.mts'
import {
  createCoverageBaselineVerifier,
  createCoverageCapacity,
  measureCapacityCoveragePhase,
} from './capacity.mts'
import type { CoverageCapacitySession } from './lane-budget.mts'

import {
  coverageRunBudgetMs,
  readCoverageBudgets,
} from './budget-allowances.mts'
import type { CoverageBudgetPolicy } from './budget-allowances.mts'

import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  COVERAGE_HELP,
  coverageBaselineLane,
  parseCoverageOptions,
} from './options.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { isAgent } from '@fleet/lib-stable/env/agents'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { getScriptLogger } from '../process/script-output.mts'

import {
  registerActiveRun,
  unregisterActiveRun,
} from '../process/active-run-marker.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain, runMainAsync } from '../process/main/run.mts'
import { assertWorkspaceDependenciesInstalled } from '../lib/workspace-installation.mts'
import { makeCoverageBadge } from '../gen/coverage-badge.mts'
import { readmeBadgeForm } from '../lib/coverage-badge.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export {
  COVERAGE_SCRATCH_DIR,
  IncompleteChildCaptureError,
  MissingTierCoverageError,
}
import type { CoverThresholds } from './discovery.mts'
import { groupThresholdFailures } from './group-thresholds.mts'
import {
  buildChildrenCoverageReport,
  buildWithSourceMaps,
  captureEnvSnapshot,
  collectChurnNotes,
  collectLiveActorNotes,
  countCoverableFiles,
  countRawV8Profiles,
  executeTestSuites,
  IncompleteChildCaptureError,
  isConversionEmptyDespiteProfiles,
  pnpmDirChurned,
  reexecWithHeapHeadroom,
  resolveRunPlan,
  runQuietCommand,
  shouldRetryForChurn,
  shouldRetryForEmptyConversion,
  waitForPnpmQuiescence,
} from './execution.mts'
export {
  countRawV8Profiles,
  isChurnAttributableFailure,
  isConversionEmptyDespiteProfiles,
  pnpmDirChurned,
  shouldRetryForChurn,
  shouldRetryForEmptyConversion,
  waitForPnpmQuiescence,
} from './execution.mts'
export type {
  ChurnRetryDecision,
  EmptyConversionDecision,
  EmptyConversionRetryDecision,
  QuiescenceDeps,
  QuiescenceOptions,
} from './execution.mts'
import {
  buildSuiteFailureReport,
  cleanOutputText,
  computeThresholdFailures,
  evaluateBudgetOverrun,
  parseTypeCoveragePercentValue,
  renderCodeCoverageDisplay,
  reportCoverageHeader,
  reportCoverageSuccess,
  resolveConfiguredTestBudgetMs,
} from './report.mts'
import { coverBudgetMs } from '../constants/test-budget.mts'
import type { TestLane } from '../constants/test-budget.mts'
import { capacityCoveragePolicy, createSuiteBudget } from './lane-budget.mts'
import type { SuiteBudget } from './lane-budget.mts'
import { COVERAGE_SCOPE } from './scope.mts'
import { recordTypeCoverageResult } from './types/report.mts'
import { measureCoverageLane } from './measure.mts'
import { resolveCoverageConfig } from '../../../.config/vowen/vitest.coverage.vowen.config.mts'
import { ensurePinnedNode } from '../lib/ensure-node.mts'
import {
  COVERAGE_DIR,
  COVERAGE_SCRATCH_DIR,
  COVERAGE_SUMMARY_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { runBunCoverageLanes } from './bun-lanes.mts'
import { coveragePhaseTimings, startCoveragePhase } from './phases.mts'
import { runNativeCoverageLanes } from './native-report.mts'
export { runNativeCoverageLanes } from './native-report.mts'
import type { LaneCoverageTotals } from './line-totals.mts'
import { cumulativeCoverageFailure } from './line-totals.mts'
import type { AggregateCoverage } from '../util/coverage-merge.mts'
import {
  mergeCoverageFinal,
  MissingTierCoverageError,
} from '../util/coverage-merge.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const rootPath = REPO_ROOT

const logger = getScriptLogger()

const COVER_MAX_ATTEMPTS = 3

export interface SuiteResult {
  timedOut?: boolean | undefined
  exitCode: number
  stdout: string
  stderr: string
}

export interface TestSuitesResult {
  combined: SuiteResult
  isolatedResult: SuiteResult | undefined
  mainResult: SuiteResult
}

export interface EnvSnapshot {
  readonly lockfileMtimeMs: number
  readonly pnpmDirMtimeMs: number
  readonly startedAt: number
}

export function checkThresholds(
  aggregate: AggregateCoverage | undefined,
  thresholds: CoverThresholds | undefined,
): string[] {
  return computeThresholdFailures(aggregate, thresholds)
}

export function cleanOutput(text: string): string {
  return cleanOutputText(text)
}

export async function runQuiet(
  args: string[],
  config: { cwd: string; env?: NodeJS.ProcessEnv | undefined },
): Promise<SuiteResult> {
  return runQuietCommand(args, config)
}

export function resolveTestBudgetMs(): number {
  return resolveConfiguredTestBudgetMs()
}

export function warnIfOverBudget(suiteMs: number, budgetMs: number): boolean {
  return evaluateBudgetOverrun(suiteMs, budgetMs)
}

export function parseTypeCoveragePercent(output: string): number | undefined {
  return parseTypeCoveragePercentValue(output)
}

export function extractSuiteFailureLines(
  name: string,
  result: SuiteResult,
): string[] {
  return buildSuiteFailureReport(name, result)
}

export function snapshotEnvState(): EnvSnapshot {
  return captureEnvSnapshot()
}

export function describeLiveActors(windowMs: number): string[] {
  return collectLiveActorNotes(windowMs)
}

export function describeChurnSince(snapshot: EnvSnapshot): string[] {
  return collectChurnNotes(snapshot)
}

export async function runTestSuites(
  mainArgs: string[],
  isolatedArgs: string[] | undefined,
  options: {
    allowFilteredEmptySuites?: boolean | undefined
    budgetMs?: number | undefined
    lanes?: readonly TestLane[] | undefined
    suiteBudget?: SuiteBudget | undefined
  } = {},
): Promise<TestSuitesResult> {
  return executeTestSuites(mainArgs, isolatedArgs, options)
}

export function displayCodeCoverage(
  mainOutput: string,
  combinedOutput: string,
  aggregateCoverage: AggregateCoverage | undefined,
  config: {
    showDetail: boolean
    typeCoveragePercent: number | undefined
    showUncovered?: boolean | undefined
    cumulative?: LaneCoverageTotals | undefined
    partial?: boolean | undefined
  },
): void {
  renderCodeCoverageDisplay(
    mainOutput,
    combinedOutput,
    aggregateCoverage,
    config,
  )
}

export async function convertChildrenCoverage(): Promise<boolean> {
  return buildChildrenCoverageReport()
}

export function warnOnLiveActors(): void {
  const liveActors = describeLiveActors(10 * 60 * 1000)
  if (liveActors.length === 0) {
    return
  }
  logger.warn(
    'Live foreign actor(s) detected — baseline results may be churn-poisoned:',
  )
  logger.group()
  for (const line of liveActors) {
    logger.warn(line)
  }
  logger.groupEnd()
}

export async function applyCoverageGates(config: {
  cumulativeCoverageThreshold?: number | undefined
  capacity?: CoverageCapacitySession | undefined
  budgetPolicy?: CoverageBudgetPolicy | undefined
  aggregate: AggregateCoverage | undefined
  combinedOutput: string
  exitCode: number
  mainOutput: string
  showDetail: boolean
  thresholds: CoverThresholds | undefined
  groupThresholds?: Record<string, CoverThresholds> | undefined
  typeCoveragePercent: number | undefined
}): Promise<number> {
  const {
    aggregate,
    combinedOutput,
    exitCode,
    mainOutput,
    showDetail,
    thresholds,
    typeCoveragePercent,
  } = { __proto__: null, ...config } as typeof config
  let code = exitCode
  if (
    !COVERAGE_SCOPE &&
    !aggregate &&
    thresholds &&
    Object.keys(thresholds).length
  ) {
    logger.error(
      'Coverage aggregate is missing. Rerun coverage before evaluating thresholds.',
    )
    code ||= 1
  }
  const thresholdFailures = COVERAGE_SCOPE
    ? []
    : checkThresholds(aggregate, thresholds)
  if (thresholdFailures.length) {
    logger.warn(
      `::warning::Coverage below threshold: ${thresholdFailures.join(', ')}`,
    )
  }
  const groupFailures = COVERAGE_SCOPE
    ? []
    : groupThresholdFailures(rootPath, aggregate?.files, config.groupThresholds)
  if (groupFailures.length) {
    logger.warn(
      `::warning::Grouped coverage below threshold: ${groupFailures.join(', ')}`,
    )
  }
  const native = await measureCapacityCoveragePhase(
    config.capacity,
    'native coverage',
    () =>
      runNativeCoverageLanes(
        aggregate
          ? {
              coveredLines: aggregate.coveredLines,
              totalLines: aggregate.totalLines,
            }
          : undefined,
        {
          complete: exitCode === 0,
          budgetPolicy: config.budgetPolicy
            ? capacityCoveragePolicy(config.budgetPolicy, {
                capacity: config.capacity,
              })
            : undefined,
        },
      ),
  )
  const cumulativeFailure = COVERAGE_SCOPE
    ? undefined
    : cumulativeCoverageFailure(native.cumulative, {
        threshold: config.cumulativeCoverageThreshold,
      })
  if (cumulativeFailure) {
    logger.warn(`::warning::${cumulativeFailure}`)
  }
  displayCodeCoverage(mainOutput, combinedOutput, aggregate, {
    showDetail,
    typeCoveragePercent,
    showUncovered: thresholdFailures.length > 0 || !isAgent(),
    cumulative: native.cumulative,
    partial: Boolean(COVERAGE_SCOPE),
  })
  if (native.exitCode !== 0) {
    code = code === 0 ? native.exitCode : code
  }
  return code
}

/**
 * The bun lane owns its whole run: bun writes lcov, the lane folds it into the
 * same aggregate the vitest merge produces, persists the summary the badge
 * reads, and applies the thresholds itself.
 */
function runBunCommand(
  args: string[],
  config: { timeoutMs: number },
): Promise<SuiteResult> {
  const { timeoutMs } = { __proto__: null, ...config } as typeof config
  return runQuietCommand(args, { cwd: rootPath, timeoutMs })
}

export async function runBunRunnerLane(config: {
  runtimeMaxMs?: number | undefined
  capacity?: CoverageCapacitySession | undefined
  budgetPolicy?: CoverageBudgetPolicy | undefined
  buildFailed: boolean
  plan: ReturnType<typeof resolveRunPlan>
  showDetail: boolean
}): Promise<number> {
  const { buildFailed, plan, showDetail } = {
    __proto__: null,
    ...config,
  } as typeof config
  const budgetPolicy = config.budgetPolicy ?? readCoverageBudgets(rootPath)
  const runtimeBudget = createSuiteBudget(
    rootPath,
    coverageRunBudgetMs(budgetPolicy, coverBudgetMs(), {
      lane: COVERAGE_SCOPE,
    }),
    {
      policy: budgetPolicy,
      capacity: config.capacity,
      runtimeMaxMs: config.runtimeMaxMs,
    },
  )
  const lane = await runBunCoverageLanes({
    configPath: plan.configPath ?? '<no keel.json>',
    coverConfig: plan.coverConfig,
    coverageDir: COVERAGE_DIR,
    passthroughArgs: plan.passthroughArgs,
    repoRoot: rootPath,
    lane: COVERAGE_SCOPE,
    budget: runtimeBudget,
    runner: runBunCommand,
    summaryPath: COVERAGE_SUMMARY_PATH,
  })
  writeFileSync(
    path.join(COVERAGE_DIR, 'test-budget-report.json'),
    JSON.stringify({
      version: 1,
      scope: COVERAGE_SCOPE ?? 'full',
      runner: 'bun',
      capacity: config.capacity?.budget(runtimeBudget.originalTotalMs),
      budgetPolicy: config.budgetPolicy,
      suiteBudgetMs: runtimeBudget.totalMs,
      suiteWallMs: lane.wallMs,
      aggregateThresholdsEvaluated: !COVERAGE_SCOPE,
      lanes: lane.lanes,
    }),
  )
  if (lane.notApplicable) {
    return buildFailed ? 1 : lane.exitCode
  }
  const exitCode = await applyCoverageGates({
    capacity: config.capacity,
    budgetPolicy: config.budgetPolicy,
    aggregate: lane.aggregate,
    combinedOutput: '',
    exitCode: lane.exitCode,
    mainOutput: '',
    showDetail,
    thresholds: plan.coverConfig.thresholds,
    groupThresholds: plan.coverConfig.groupThresholds,
    cumulativeCoverageThreshold: plan.coverConfig.cumulativeCoverageThreshold,
    typeCoveragePercent: undefined,
  })
  return buildFailed ? 1 : exitCode
}

/**
 * `--type-only`: run the type-coverage command alone and print its percentage.
 * No test suite runs, so no native lane runs either.
 */
export async function runTypeCoverageOnlyLane(
  typeCoverageArgs: string[],
): Promise<number> {
  const typeCoverageResult = await runQuiet(typeCoverageArgs, { cwd: rootPath })
  const { exitCode, percent: typeCoveragePercent } = recordTypeCoverageResult({
    result: typeCoverageResult,
    reportDir: COVERAGE_DIR,
  })
  if (typeCoveragePercent !== undefined) {
    debugNs('keel:cover', '')
    if (!isAgent()) {
      logger.log(' Coverage Summary')
    }
    if (!isAgent()) {
      logger.log(' ───────────────────────────────')
    }
    logger.log(` Type Coverage: ${typeCoveragePercent.toFixed(2)}%`)
    debugNs('keel:cover', '')
  }
  return exitCode
}

/**
 * Convert the raw subprocess coverage the suites' children wrote, then merge
 * every tier. A provably-incomplete capture and a dropped tier are each
 * reported LOUD and flagged rather than merged into a partial that would
 * silently under-report.
 */
export async function convertAndMergeCoverage(config: {
  expectedTiers: string[] | undefined
}): Promise<{
  aggregateCoverage: AggregateCoverage | undefined
  captureIncomplete: boolean
  tierDropped: boolean
}> {
  const { expectedTiers } = { __proto__: null, ...config } as typeof config
  let aggregateCoverage: AggregateCoverage | undefined
  let captureIncomplete = false
  let tierDropped = false
  try {
    await convertChildrenCoverage()
  } catch (e) {
    captureIncomplete = true
    if (e instanceof IncompleteChildCaptureError) {
      logger.error(`Subprocess coverage capture incomplete: ${errorMessage(e)}`)
    } else {
      logger.error(`Subprocess coverage conversion failed: ${errorMessage(e)}`)
    }
  }
  try {
    aggregateCoverage = await mergeCoverageFinal({
      expectedTiers,
      logger,
      rootPath,
    })
  } catch (e) {
    if (e instanceof MissingTierCoverageError) {
      logger.error(`Coverage tier dropped: ${errorMessage(e)}`)
      tierDropped = true
    } else {
      logger.error(`Could not compute aggregate coverage: ${errorMessage(e)}`)
      captureIncomplete = true
    }
  }
  return { aggregateCoverage, captureIncomplete, tierDropped }
}

export async function runCoverageAttempts(config: {
  allowFilteredEmptySuites?: boolean | undefined
  runtimeMaxMs?: number | undefined
  capacity?: CoverageCapacitySession | undefined
  budgetPolicy?: CoverageBudgetPolicy | undefined
  budgetMs: number
  expectedTiers: string[] | undefined
  isolatedVitestArgs: string[] | undefined
  mainVitestArgs: string[]
}): Promise<{
  aggregateCoverage: AggregateCoverage | undefined
  captureIncomplete: boolean
  conversionEmptyDespiteProfiles: boolean
  rawProfileCount: number
  suiteResults: TestSuitesResult
  tierDropped: boolean
}> {
  const {
    allowFilteredEmptySuites,
    budgetMs,
    expectedTiers,
    isolatedVitestArgs,
    mainVitestArgs,
  } = {
    __proto__: null,
    ...config,
  } as typeof config
  let suiteResults: TestSuitesResult
  let aggregateCoverage: AggregateCoverage | undefined
  let conversionEmptyDespiteProfiles = false
  let rawProfileCount = 0
  let captureIncomplete = false
  let tierDropped = false
  let attempt = 1
  const suiteBudget = createSuiteBudget(rootPath, budgetMs, {
    runtimeMaxMs: config.runtimeMaxMs,
    policy: config.budgetPolicy,
    capacity: config.capacity,
  })
  for (;;) {
    await suiteBudget.refresh(mainVitestArgs)
    const beforeRun = snapshotEnvState()
    const suiteStart = performance.now()
    // eslint-disable-next-line no-await-in-loop
    suiteResults = await runTestSuites(mainVitestArgs, isolatedVitestArgs, {
      budgetMs: suiteBudget.remainingRunMs(),
      lanes: COVERAGE_SCOPE ? [COVERAGE_SCOPE] : ['fast', 'mid', 'slow'],
      suiteBudget,
      allowFilteredEmptySuites,
    })
    if (suiteResults.combined.timedOut) {
      break
    }
    warnIfOverBudget(performance.now() - suiteStart, suiteBudget.totalMs)
    const churnedDuringRun = pnpmDirChurned(beforeRun, snapshotEnvState())
    const failed = suiteResults.combined.exitCode !== 0

    rawProfileCount = countRawV8Profiles()

    // eslint-disable-next-line no-await-in-loop
    const merged = await measureCapacityCoveragePhase(
      config.capacity,
      'convert and merge',
      () => convertAndMergeCoverage({ expectedTiers }),
    )
    aggregateCoverage = merged.aggregateCoverage
    captureIncomplete = merged.captureIncomplete
    tierDropped = merged.tierDropped

    const coverableFileCount = countCoverableFiles(
      rootPath,
      resolveCoverageConfig().include ?? [],
    )
    conversionEmptyDespiteProfiles = isConversionEmptyDespiteProfiles({
      coverableFileCount,
      hasMeasurableStatements:
        aggregateCoverage !== undefined &&
        aggregateCoverage.totalStatements > 0,
      rawProfileCount,
    })
    if (rawProfileCount > 0 && coverableFileCount === 0) {
      logger.warn(
        `v8 coverage lane SKIPPED: the coverage \`include\` set resolves to 0 files under ${rootPath}, so there is no JS surface to measure. This is a skip, not a pass — the native lanes below carry this repo's coverage. Give the repo a \`coverage.include\` in .config/repo/keel.json if it does ship JS.`,
      )
    }

    const retryForChurn = shouldRetryForChurn({
      attempt,
      churnedDuringRun,
      failed,
      failureOutput:
        suiteResults.combined.stderr + suiteResults.combined.stdout,
      maxAttempts: COVER_MAX_ATTEMPTS,
    })
    const retryForEmptyConversion =
      !failed &&
      shouldRetryForEmptyConversion({
        attempt,
        conversionEmpty: conversionEmptyDespiteProfiles,
        maxAttempts: COVER_MAX_ATTEMPTS,
      })
    if (!retryForChurn && !retryForEmptyConversion) {
      break
    }
    if (failed) {
      reportSuiteFailureContext({
        attempt,
        envSnapshot: beforeRun,
        suiteResults,
      })
    }
    if (retryForEmptyConversion) {
      logger.warn(
        `Coverage conversion produced empty output despite ${rawProfileCount} raw v8 profile(s) (attempt ${attempt}/${COVER_MAX_ATTEMPTS}) — a v8→istanbul conversion failure (typically a mid-run node_modules/.pnpm churn), NOT a real 0%. Waiting for install-state to settle, then re-running to regenerate + reconvert.`,
      )
    } else {
      logger.warn(
        `Suite failed while node_modules/.pnpm churned mid-run (attempt ${attempt}/${COVER_MAX_ATTEMPTS}) — treating as INCONCLUSIVE; waiting for install-state to settle before re-running.`,
      )
    }
    attempt += 1
    // eslint-disable-next-line no-await-in-loop
    await waitForPnpmQuiescence({
      maxWaitMs: Math.min(15_000, suiteBudget.remainingRunMs()),
    })
    const remainingBudgetMs = suiteBudget.remainingRunMs()
    if (remainingBudgetMs === 0) {
      const message =
        'Coverage retry budget exhausted before another suite attempt.'
      logger.error(message)
      suiteResults = {
        ...suiteResults,
        combined: {
          ...suiteResults.combined,
          exitCode: 1,
          timedOut: true,
          stderr: `${suiteResults.combined.stderr}\n${message}`,
        },
      }
      break
    }
  }
  return {
    aggregateCoverage,
    captureIncomplete,
    conversionEmptyDespiteProfiles,
    rawProfileCount,
    suiteResults,
    tierDropped,
  }
}

/**
 * A failing suite must say WHY before the terminal "Coverage failed": per-suite
 * vitest errors (config-level threshold misses, test failures) live only in the
 * captured suite output, and any churn during the run is weighed beside them.
 */
export function reportSuiteFailureContext(config: {
  attempt?: number | undefined
  envSnapshot: EnvSnapshot
  suiteResults: TestSuitesResult
}): void {
  const { attempt, envSnapshot, suiteResults } = {
    __proto__: null,
    ...config,
  } as typeof config
  const { combined, isolatedResult, mainResult } = suiteResults
  if (combined.exitCode === 0) {
    return
  }
  const suffix = attempt === undefined ? '' : `-attempt-${attempt}`
  const failureLines = [
    ...extractSuiteFailureLines(`main${suffix}`, mainResult),
    ...(isolatedResult
      ? extractSuiteFailureLines(`isolated${suffix}`, isolatedResult)
      : []),
  ]
  for (let i = 0, { length } = failureLines; i < length; i += 1) {
    const line = failureLines[i]!
    logger.error(line)
  }
  const churn = describeChurnSince(envSnapshot)
  if (churn.length > 0) {
    logger.warn(
      'Concurrent-churn evidence (weigh failures against this before treating them as regressions):',
    )
    logger.group()
    for (const line of churn) {
      logger.warn(line)
    }
    logger.groupEnd()
  }
}

/**
 * The vitest lane: the retrying suite run, the type-coverage read, the
 * false-green guard, then the shared display + threshold + native gates.
 * Returns the run's exit code.
 */
export async function runVitestRunnerLane(config: {
  allowFilteredEmptySuites: boolean
  cumulativeCoverageThreshold?: number | undefined
  runtimeMaxMs?: number | undefined
  capacity?: CoverageCapacitySession | undefined
  budgetPolicy?: CoverageBudgetPolicy | undefined
  codeOnly: boolean
  envSnapshot: EnvSnapshot
  isolatedVitestArgs: string[] | undefined
  mainVitestArgs: string[]
  showDetail: boolean
  thresholds: CoverThresholds | undefined
  groupThresholds?: Record<string, CoverThresholds> | undefined
  typeCoverageArgs: string[]
}): Promise<number> {
  const {
    codeOnly,
    allowFilteredEmptySuites,
    envSnapshot,
    isolatedVitestArgs,
    mainVitestArgs,
    showDetail,
    thresholds,
    groupThresholds,
    typeCoverageArgs,
  } = { __proto__: null, ...config } as typeof config
  const budgetPolicy = config.budgetPolicy ?? readCoverageBudgets(rootPath)
  const expectedTiers =
    getEnvValue('KEEL_COVER_STRICT_TIERS') === '1'
      ? ['shared', ...(isolatedVitestArgs ? ['isolated'] : [])]
      : undefined

  const {
    aggregateCoverage,
    captureIncomplete,
    conversionEmptyDespiteProfiles,
    rawProfileCount,
    suiteResults,
    tierDropped,
  } = await runCoverageAttempts({
    runtimeMaxMs: config.runtimeMaxMs,
    capacity: config.capacity,
    budgetPolicy,
    budgetMs: coverageRunBudgetMs(budgetPolicy, coverBudgetMs(), {
      lane: COVERAGE_SCOPE,
    }),
    expectedTiers,
    isolatedVitestArgs,
    mainVitestArgs,
    allowFilteredEmptySuites,
  })

  const { combined, mainResult } = suiteResults
  let exitCode = combined.exitCode
  if (captureIncomplete) {
    exitCode = exitCode === 0 ? 1 : exitCode
  }
  if (tierDropped) {
    exitCode = exitCode === 0 ? 1 : exitCode
  }

  let typeCoveragePercent: number | undefined
  if (!codeOnly && !combined.timedOut) {
    const typeCoverageResult = await measureCapacityCoveragePhase(
      config.capacity,
      'type coverage',
      () => runQuiet(typeCoverageArgs, { cwd: rootPath }),
    )
    const typeCoverage = recordTypeCoverageResult({
      aggregate: aggregateCoverage,
      result: typeCoverageResult,
      reportDir: COVERAGE_DIR,
    })
    exitCode ||= typeCoverage.exitCode
    typeCoveragePercent = typeCoverage.percent
  }

  if (conversionEmptyDespiteProfiles) {
    logger.error(
      `Coverage conversion produced empty output despite ${rawProfileCount} raw v8 profile(s). ` +
        `Where: mergeCoverageFinal over ${COVERAGE_DIR}. ` +
        `Fix: re-run \`pnpm run cover\` on a quiescent tree, or investigate the conversion step (c8 Report / vitest v8 provider).`,
    )
    exitCode = exitCode === 0 ? 1 : exitCode
  }

  exitCode = await applyCoverageGates({
    capacity: config.capacity,
    budgetPolicy: config.budgetPolicy,
    aggregate: aggregateCoverage,
    cumulativeCoverageThreshold: config.cumulativeCoverageThreshold,
    combinedOutput: cleanOutput(combined.stdout + combined.stderr),
    exitCode,
    mainOutput: cleanOutput(mainResult.stdout + mainResult.stderr),
    showDetail,
    thresholds,
    groupThresholds,
    typeCoveragePercent,
  })

  reportSuiteFailureContext({ envSnapshot, suiteResults })
  return exitCode
}

function reportCoverageConfigErrors(errors: readonly string[]): void {
  for (let i = 0, { length } = errors; i < length; i += 1) {
    logger.error(errors[i]!)
  }
}

export async function main(): Promise<void> {
  ensurePinnedNode()
  const values = parseCoverageOptions(getScriptArgs())
  process.env['COVERAGE'] = 'true'
  const capacity = createCoverageCapacity({
    root: rootPath,
    args: getScriptArgs(),
  })
  try {
    await capacity.refresh()
  } catch (error) {
    logger.error(errorMessage(error))
    process.exitCode = 1
    return
  }
  const budgetPolicy = readCoverageBudgets(rootPath, {
    renewLane: coverageBaselineLane(values, COVERAGE_SCOPE),
  })
  reportCoverageHeader()
  debugNs('keel:cover', '')
  const reportPath = path.join(COVERAGE_DIR, 'test-budget-report.json')
  if (existsSync(reportPath)) {
    safeDeleteSync(reportPath)
  }

  const envSnapshot = snapshotEnvState()
  warnOnLiveActors()

  const buildFailed = await measureCapacityCoveragePhase(
    capacity,
    'build preparation',
    () => buildWithSourceMaps(rootPath),
  )

  await capacity.refresh()
  const finishPlan = startCoveragePhase('resolve run plan')
  const plan = resolveRunPlan(rootPath)
  finishPlan()
  const { coverConfig, isolatedVitestArgs, mainVitestArgs, typeCoverageArgs } =
    plan

  if (plan.configErrors.length > 0) {
    reportCoverageConfigErrors(plan.configErrors)
    process.exitCode = 1
    return
  }

  if (plan.runner === 'bun') {
    if (values['measure']) {
      throw new Error('Coverage measurement requires the Vitest runner.')
    }
    const bunExitCode = await runBunRunnerLane({
      runtimeMaxMs: values.maxMs,
      capacity,
      budgetPolicy,
      buildFailed,
      plan,
      showDetail: !values['summary'],
    })
    if (bunExitCode === 0) {
      reportCoverageSuccess()
    } else {
      logger.error('Coverage failed')
    }
    process.exitCode = bunExitCode
    return
  }

  try {
    let exitCode = 0
    await capacity.refresh(mainVitestArgs)

    if (values['measure']) {
      if (!COVERAGE_SCOPE || values['type-only'] || buildFailed) {
        throw new Error(
          'Coverage measurement requires a built JavaScript lane and cannot use --type-only.',
        )
      }
      process.env['KEEL_LANE'] = COVERAGE_SCOPE
      process.env['KEEL_COVER_LANE'] = COVERAGE_SCOPE
      process.exitCode = await measureCoverageLane({
        expires: values.expires,
        autoBudget: values.autoBudget,
        verifyBaseline: createCoverageBaselineVerifier(
          capacity,
          budgetPolicy.effectiveMs[COVERAGE_SCOPE],
        ),
        capacityMultiplier: capacity.budget(
          budgetPolicy.effectiveMs[COVERAGE_SCOPE],
        ).multiplier,
        lane: COVERAGE_SCOPE,
        plan,
        outputDir: COVERAGE_DIR,
        budgetMs: capacity.budget(budgetPolicy.effectiveMs[COVERAGE_SCOPE])
          .effectiveMs,
        budgetPolicy: capacityCoveragePolicy(budgetPolicy, { capacity }),
      })
      return
    }

    if (values['type-only']) {
      exitCode = await runTypeCoverageOnlyLane(typeCoverageArgs)
    } else {
      exitCode = await runVitestRunnerLane({
        runtimeMaxMs: values.maxMs,
        capacity,
        budgetPolicy,
        codeOnly: values['code-only'] === true,
        allowFilteredEmptySuites: plan.passthroughArgs.length > 0,
        envSnapshot,
        isolatedVitestArgs,
        mainVitestArgs,
        showDetail: !values['summary'],
        thresholds: coverConfig.thresholds,
        groupThresholds: coverConfig.groupThresholds,
        cumulativeCoverageThreshold: coverConfig.cumulativeCoverageThreshold,
        typeCoverageArgs,
      })
    }

    if (buildFailed) {
      exitCode = 1
    }

    if (exitCode === 0) {
      reportCoverageSuccess()
    } else {
      logger.error('Coverage failed')
    }

    process.exitCode = exitCode
  } catch (e) {
    logger.error(`Coverage script failed: ${errorMessage(e)}`)
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs coverage, refreshes the repository badge, and prints a summary',
  heavyJob: 'coverage',
  help: COVERAGE_HELP,
  json: 'result',
}

export async function executeCoverEntrypoint(): Promise<void> {
  reexecWithHeapHeadroom(fileURLToPath(import.meta.url))
  assertWorkspaceDependenciesInstalled(rootPath)
  registerActiveRun()
  const commandStarted = performance.now()
  const startedAt = new Date().toISOString()
  let completed = false
  try {
    await main()
    const args = getScriptArgs()
    const fullCoverageRun = args.every(
      arg => arg === '--summary' || arg === '--code-only',
    )
    const readmePath = path.join(REPO_ROOT, 'README.md')
    if (
      (process.exitCode ?? 0) === 0 &&
      fullCoverageRun &&
      existsSync(readmePath) &&
      readmeBadgeForm(readFileSync(readmePath, 'utf8'))
    ) {
      process.exitCode = makeCoverageBadge({ repoRoot: REPO_ROOT })
    }
    completed = true
  } finally {
    const reportPath = path.join(COVERAGE_DIR, 'test-budget-report.json')
    if (existsSync(reportPath)) {
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<
        string,
        unknown
      >
      writeFileSync(
        reportPath,
        JSON.stringify({
          ...report,
          startedAt,
          completedAt: new Date().toISOString(),
          commandWallMs: performance.now() - commandStarted,
          phases: coveragePhaseTimings(),
          exitCode: completed ? (process.exitCode ?? 0) : 1,
        }),
      )
    }
    unregisterActiveRun()
    if (completed && (process.exitCode ?? 0) === 0) {
      safeDeleteSync(COVERAGE_SCRATCH_DIR, { recursive: true })
    }
  }
}

export async function runCoverEntrypoint(): Promise<void> {
  await runMainAsync(executeCoverEntrypoint)
}

if (isMainModule(import.meta.url)) {
  runMain(executeCoverEntrypoint, SCRIPT_META)
}
