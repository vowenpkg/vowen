import type { CoverageBudgetPolicy } from './budget-allowances.mts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import crypto from 'node:crypto'

import { executeTestSuites } from './execution.mts'
import type { RunPlan } from './execution.mts'
import type { TestSuitesResult } from './run.mts'
import type { TestLane } from '../constants/test-budget.mts'
import type { CoverageBudgetExpiry } from '../constants/test-budget.mts'
import {
  COVERAGE_BASELINE_HEADROOM_RATIO,
  laneBudgetMs,
} from '../constants/test-budget.mts'
import { writeCoverageAllowance } from './allowance.mts'
import type { CoverageAllowanceUpdate } from './allowance.mts'
import { runGit } from '../../../.claude/hooks/vowen/_shared/git-runner.mts'
import { REPO_ROOT } from '../paths.mts'
import { strictDeleteSync } from '../fs/strict.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'

const logger = getDefaultLogger()

export interface CoverageMeasurementConfig {
  expires?: CoverageBudgetExpiry | undefined
  budgetPolicy?: CoverageBudgetPolicy | undefined
  lane: TestLane
  plan: RunPlan
  outputDir: string
  budgetMs: number
  autoBudget?: boolean | undefined
  capacityMultiplier?: number | undefined
  verifyBaseline?: (() => Promise<void>) | undefined
}

interface MeasurementTests {
  total: number
  passed: number
  failed: number
  skipped: number
  todo: number
}

interface MeasurementTier {
  tier: string
  reportPath: string
  valid: boolean
  files: number
  tests: MeasurementTests
}

function measurementCounter(
  report: Record<string, unknown>,
  key: string,
): number {
  const value = report[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(
      `Invalid test counter. Where: measurement JSON ${key}. Saw: ${String(value)}; wanted a nonnegative integer. Fix: rerun measurement with the JSON reporter.`,
    )
  }
  return value
}

function readMeasurementTier(
  tier: string,
  reportPath: string,
): MeasurementTier {
  const result: MeasurementTier = {
    tier,
    reportPath,
    valid: false,
    files: 0,
    tests: { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
  }
  try {
    const report: unknown = JSON.parse(readFileSync(reportPath, 'utf8'))
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      return result
    }
    const counts = report as Record<string, unknown>
    if (!Array.isArray(counts['testResults'])) {
      return result
    }
    result.tests = {
      total: measurementCounter(counts, 'numTotalTests'),
      passed: measurementCounter(counts, 'numPassedTests'),
      failed: measurementCounter(counts, 'numFailedTests'),
      skipped: measurementCounter(counts, 'numPendingTests'),
      todo: measurementCounter(counts, 'numTodoTests'),
    }
    result.files = counts['testResults'].length
    result.valid = true
  } catch {}
  return result
}

function measurementArgs(args: string[], reportPath: string): string[] {
  return [
    ...args,
    '--reporter=json',
    `--reporter=${path.join(REPO_ROOT, 'scripts/vowen/cover/measure-reporter.mts')}`,
    `--outputFile.json=${reportPath}`,
  ]
}

function measurementHead(): string | undefined {
  try {
    const result = runGit(['rev-parse', 'HEAD'], { cwd: REPO_ROOT })
    const head = String(result.stdout).trim()
    return result.status === 0 && /^[a-f\d]{40,64}$/u.test(head)
      ? head
      : undefined
  } catch {
    return undefined
  }
}

function measurementSourceIdentity(): string {
  const result = runGit(['diff', '--no-ext-diff', '--binary', 'HEAD'], {
    cwd: REPO_ROOT,
  })
  if (result.status !== 0) {
    throw new Error(
      'Coverage baseline source check failed. Where: Git diff. Saw: an unsuccessful diff; wanted a source snapshot. Fix: repair Git access and rerun.',
    )
  }
  const untracked = runGit(
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { cwd: REPO_ROOT },
  )
  if (untracked.status !== 0 || String(untracked.stdout).length > 0) {
    throw new Error(
      'Coverage baseline source check failed. Where: Git untracked files. Saw: untracked files or an unsuccessful inventory; wanted recorded source. Fix: commit source files before measuring a baseline.',
    )
  }
  return crypto.createHash('sha256').update(String(result.stdout)).digest('hex')
}

function assertMeasurementSource(
  head: string | undefined,
  sourceIdentity: string | undefined,
): void {
  if (
    head !== measurementHead() ||
    sourceIdentity !== measurementSourceIdentity()
  ) {
    throw new Error(
      'Coverage baseline source changed. Where: measured repository. Saw: a different HEAD or tracked diff; wanted unchanged source. Fix: finish source edits before rerunning the baseline.',
    )
  }
}

function measurementExitCode(config: {
  head: string | undefined
  complete: boolean
  suites: TestSuitesResult | undefined
  tests: MeasurementTests
  overrunMs: number
}): number {
  return !config.head ||
    !config.complete ||
    config.suites?.combined.exitCode !== 0 ||
    config.tests.failed > 0 ||
    config.overrunMs > 0
    ? 1
    : 0
}

function measurementCompleted(tiers: MeasurementTier[]): boolean {
  return (
    tiers.every(tier => tier.valid) &&
    tiers.some(tier => tier.files > 0) &&
    tiers.some(tier => tier.tests.passed + tier.tests.failed > 0)
  )
}

function prepareMeasurementBaseline(
  config: CoverageMeasurementConfig,
): string | undefined {
  if (
    config.autoBudget &&
    (config.plan.passthroughArgs.length ||
      (config.capacityMultiplier ?? 1) !== 1)
  ) {
    throw new Error(
      'Coverage baseline cannot use modified execution. Where: measurement plan. Saw: test arguments or a capacity multiplier; wanted a complete lane at normal capacity. Fix: remove test filters and overrides, and rerun at normal capacity.',
    )
  }
  return config.autoBudget ? measurementSourceIdentity() : undefined
}

async function completeMeasurementBaseline(
  config: CoverageMeasurementConfig,
  state: {
    head: string | undefined
    sourceIdentity: string | undefined
    durationMs: number
    exitCode: number
    executionError: string | undefined
  },
) {
  const { head, sourceIdentity, durationMs } = state
  const { lane } = config
  let { exitCode, executionError } = state
  let allowanceUpdate: CoverageAllowanceUpdate | undefined
  let baseline:
    | { measuredMs: number; headroomRatio: number; maxMs: number }
    | undefined
  if (config.autoBudget && exitCode === 0) {
    try {
      await config.verifyBaseline?.()
      assertMeasurementSource(head, sourceIdentity)
      if (!Number.isFinite(durationMs) || durationMs <= 0) {
        throw new Error(
          'Coverage baseline duration is invalid. Where: measurement clock. Saw: a nonpositive or nonfinite duration; wanted a positive duration. Fix: rerun the complete measurement.',
        )
      }
      const baseMs = config.budgetPolicy?.baseMs[lane] ?? laneBudgetMs(lane)
      const maxMs = Math.max(
        baseMs,
        Math.ceil(durationMs * (1 + COVERAGE_BASELINE_HEADROOM_RATIO)),
      )
      allowanceUpdate = {
        expires: config.expires,
        lane,
        remove: maxMs === baseMs,
        maxMs,
        measuredMs: Math.ceil(durationMs),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        reason: `Measured ${durationMs.toFixed(3)} ms at ${head}; ${COVERAGE_BASELINE_HEADROOM_RATIO * 100}% headroom; ${process.platform}/${process.arch}, Node ${process.version}.`,
        runId: getEnvValue('GITHUB_RUN_ID') ?? `local:${head}`,
      }
      baseline = {
        measuredMs: durationMs,
        headroomRatio: COVERAGE_BASELINE_HEADROOM_RATIO,
        maxMs,
      }
    } catch (error) {
      executionError = errorMessage(error)
      exitCode = 1
    }
  }
  return {
    __proto__: null,
    exitCode,
    executionError,
    baseline,
    allowanceUpdate,
    beforeWrite: () => assertMeasurementSource(head, sourceIdentity),
  }
}

async function persistMeasurementReport(
  outputDir: string,
  report: Record<string, unknown>,
  update: CoverageAllowanceUpdate | undefined,
  beforeWrite: () => void,
): Promise<number> {
  const filename = path.join(outputDir, 'measurement.json')
  function writeReport(): void {
    writeFileSync(
      filename,
      stringifyWithFormatting(report, getDefaultFormatting()),
    )
  }
  writeReport()
  if (update) {
    try {
      await writeCoverageAllowance(update, { beforeWrite })
    } catch (error) {
      report['executionError'] = errorMessage(error)
      report['exitCode'] = 1
      delete report['baseline']
      writeReport()
    }
  }
  return report['exitCode'] as number
}

function writeMeasurementLogs(
  outputDir: string,
  suites: TestSuitesResult | undefined,
): void {
  if (suites) {
    writeFileSync(
      path.join(outputDir, 'suite.main.log'),
      suites.mainResult.stdout + suites.mainResult.stderr,
    )
    if (suites.isolatedResult) {
      writeFileSync(
        path.join(outputDir, 'suite.isolated.log'),
        suites.isolatedResult.stdout + suites.isolatedResult.stderr,
      )
    }
  }
}

export async function measureCoverageLane(
  config: CoverageMeasurementConfig,
): Promise<number> {
  const { lane, plan, outputDir, budgetMs } = {
    __proto__: null,
    ...config,
  } as CoverageMeasurementConfig
  const mainReport = path.join(outputDir, 'tests.main.json')
  const isolatedReport = path.join(outputDir, 'tests.isolated.json')
  const phaseEventsPath = path.join(outputDir, 'phase-events.jsonl')
  mkdirSync(outputDir, { recursive: true })
  for (const filename of [mainReport, isolatedReport, phaseEventsPath]) {
    strictDeleteSync(filename, { base: outputDir })
  }
  const head = measurementHead()
  const sourceIdentity = prepareMeasurementBaseline(config)
  const priorEvents = safeProcessEnv()!['KEEL_COVER_MEASURE_EVENTS']
  process.env['KEEL_COVER_MEASURE_EVENTS'] = phaseEventsPath
  const startedAt = new Date().toISOString()
  const started = performance.now()
  let suites: TestSuitesResult | undefined
  let executionError: string | undefined
  try {
    suites = await executeTestSuites(
      measurementArgs(plan.mainVitestArgs, mainReport),
      plan.isolatedVitestArgs
        ? measurementArgs(plan.isolatedVitestArgs, isolatedReport)
        : undefined,
      { measure: true },
    )
  } catch (error) {
    executionError = errorMessage(error)
  } finally {
    if (priorEvents === undefined) {
      delete process.env['KEEL_COVER_MEASURE_EVENTS']
    } else {
      process.env['KEEL_COVER_MEASURE_EVENTS'] = priorEvents
    }
  }
  const durationMs = performance.now() - started
  const endedAt = new Date().toISOString()
  const tiers = [readMeasurementTier('main', mainReport)]
  if (plan.isolatedVitestArgs) {
    tiers.push(readMeasurementTier('isolated', isolatedReport))
  }
  const tests: MeasurementTests = {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
  }
  for (let i = 0, { length } = tiers; i < length; i += 1) {
    const tier = tiers[i]!
    for (const key of [
      'total',
      'passed',
      'failed',
      'skipped',
      'todo',
    ] as const) {
      tests[key] += tier.tests[key]
    }
  }
  const complete = Boolean(suites && measurementCompleted(tiers))
  const overrunMs = Math.max(0, durationMs - budgetMs)
  let exitCode = measurementExitCode({
    head,
    complete,
    suites,
    tests,
    overrunMs: config.autoBudget ? 0 : overrunMs,
  })
  const completion = await completeMeasurementBaseline(config, {
    head,
    sourceIdentity,
    durationMs,
    exitCode,
    executionError,
  })
  exitCode = completion.exitCode
  executionError = completion.executionError
  const { baseline } = completion
  writeMeasurementLogs(outputDir, suites)
  exitCode = await persistMeasurementReport(
    outputDir,
    {
      version: 1,
      measurement: true,
      gateEvidence: false,
      thresholdsEvaluated: false,
      scope: 'JavaScript instrumented suites including coverage reports',
      excludedPhases: [
        'build preparation',
        'child-report conversion',
        'aggregate merge',
        'native coverage',
        'type coverage',
      ],
      lane,
      head: head ?? 'unavailable',
      startedAt,
      endedAt,
      durationMs,
      budgetMs,
      targetBudgetMs: config.budgetPolicy?.baseMs[lane] ?? budgetMs,
      allowance: config.budgetPolicy?.allowances[lane],
      baseline,
      overrunMs,
      complete,
      exitCode,
      executionError,
      phaseEventsPath,
      tiers,
      tests,
    },
    completion.allowanceUpdate,
    completion.beforeWrite,
  )
  logger.info(
    `Measured JavaScript instrumented suites: durationMs=${durationMs.toFixed(1)} budgetMs=${budgetMs} overrunMs=${overrunMs.toFixed(1)}; measurement=true gateEvidence=false.`,
  )
  return exitCode
}
