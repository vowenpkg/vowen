import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runBunCoverageLane } from './bun-lane.mts'
import { mergeBunLcovReports } from './bun-lcov.mts'
import { readDeclaredLanes } from './lane-budget.mts'
import {
  aggregateFromLcov,
  lcovToIstanbulSummary,
  parseLcov,
  perFileThresholdFailures,
} from './runner.mts'
import type { BunLaneResult } from './bun-lane.mts'
import type { LaneTiming, SuiteBudget } from './lane-budget.mts'
import type { TestLane } from '../constants/test-budget.mts'

const logger = getDefaultLogger()

export type BunCoverageLanesConfig = Omit<
  Parameters<typeof runBunCoverageLane>[0],
  'budgetMs' | 'budgetPolicy' | 'runBudgetMs'
> & { budget: SuiteBudget }

export interface BunCoverageLanesResult extends BunLaneResult {
  lanes: LaneTiming[]
}

function bunCoverageLaneTiming(
  lane: TestLane,
  result: BunLaneResult,
  budgetMs: number,
  reportPath: string,
): LaneTiming {
  return {
    lane,
    budgetMs: result.budgetMs ?? budgetMs,
    wallMs: result.wallMs ?? 0,
    status: result.notApplicable
      ? 'notApplicable'
      : result.timedOut
        ? 'timedOut'
        : result.exitCode
          ? 'failed'
          : 'passed',
    tests: result.tests ?? { passed: 0, failed: 0, total: 0 },
    artifacts: existsSync(reportPath) ? [reportPath] : [],
  }
}

export async function runBunCoverageLanes(
  config: BunCoverageLanesConfig,
): Promise<BunCoverageLanesResult> {
  const declared = readDeclaredLanes(config.repoRoot)
  const selected: TestLane[] = config.lane
    ? [config.lane]
    : [
        'fast',
        ...(['mid', 'slow'] as const).filter(
          lane => (declared[lane]?.length ?? 0) > 0,
        ),
      ]
  const combined = selected.length > 1
  const lcovPath = path.join(config.coverageDir, 'lcov.info')
  mkdirSync(config.coverageDir, { recursive: true })
  safeDeleteSync(lcovPath, { allowedDirs: [config.coverageDir] })
  safeDeleteSync(config.summaryPath, {
    allowedDirs: [path.dirname(config.summaryPath)],
  })
  const lanes: LaneTiming[] = []
  const reports: string[] = []
  let exitCode = 0
  for (let i = 0, { length } = selected; i < length; i += 1) {
    const lane = selected[i]!
    await config.budget.refresh(config.passthroughArgs)
    const budgetMs = Math.min(
      config.budget.remaining(lane),
      config.budget.remainingRunMs(),
    )
    if (budgetMs <= 0) {
      logger.error(`Bun ${lane} coverage has no remaining run budget.`)
      lanes.push({
        lane,
        budgetMs: 0,
        wallMs: 0,
        status: 'timedOut',
        tests: { passed: 0, failed: 0, total: 0 },
        artifacts: [],
      })
      exitCode = exitCode || 1
      break
    }
    const coverageDir = combined
      ? path.join(config.coverageDir, `bun-${lane}`)
      : config.coverageDir
    const result = await runBunCoverageLane({
      ...config,
      lane,
      coverageDir,
      summaryPath: combined
        ? path.join(coverageDir, 'coverage-summary.json')
        : config.summaryPath,
      coverConfig: combined
        ? { ...config.coverConfig, perFileThresholds: undefined }
        : config.coverConfig,
      budgetPolicy: config.budget.policy,
      runBudgetMs: budgetMs,
    })
    config.budget.record(lane, result.wallMs ?? 0)
    const reportPath = path.join(coverageDir, 'lcov.info')
    lanes.push(bunCoverageLaneTiming(lane, result, budgetMs, reportPath))
    if (!combined) {
      return { ...result, lanes }
    }
    exitCode = exitCode || result.exitCode
    if (existsSync(reportPath)) {
      reports.push(readFileSync(reportPath, 'utf8'))
    }
    if (result.timedOut) {
      break
    }
  }
  return mergeBunCoverageLanes(config, { reports, lanes, exitCode, lcovPath })
}

function mergeBunCoverageLanes(
  config: BunCoverageLanesConfig,
  state: {
    reports: string[]
    lanes: LaneTiming[]
    exitCode: number
    lcovPath: string
  },
): BunCoverageLanesResult {
  const { reports, lanes, lcovPath } = state
  const { exitCode } = state
  const wallMs = lanes.reduce((sum, lane) => sum + lane.wallMs, 0)
  try {
    const lcov = mergeBunLcovReports(reports, config.repoRoot)
    const files = parseLcov(lcov, config.repoRoot)
    const aggregate = aggregateFromLcov(files)
    if (aggregate.totalStatements === 0) {
      logger.error(
        'Combined Bun coverage collected no measurable source lines.',
      )
      return {
        aggregate: undefined,
        files,
        exitCode: exitCode || 1,
        lanes,
        wallMs,
      }
    }
    writeThroughMirrorLock(lcovPath, lcov)
    writeThroughMirrorLock(
      config.summaryPath,
      `${JSON.stringify(lcovToIstanbulSummary(files), undefined, 2)}\n`,
    )
    const failures = perFileThresholdFailures(
      files,
      config.coverConfig.perFileThresholds,
    )
    if (failures.length > 0) {
      logger.warn(
        `::warning::Per-file coverage below floor: ${failures.join(', ')}`,
      )
    }
    return { aggregate, files, exitCode, lanes, wallMs }
  } catch (error) {
    logger.error(error)
    return {
      aggregate: undefined,
      files: [],
      exitCode: exitCode || 1,
      lanes,
      wallMs,
    }
  }
}
