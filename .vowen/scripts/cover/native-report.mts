import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getScriptLogger } from '../process/script-output.mts'
import {
  COVERAGE_DIR,
  COVERAGE_SCRATCH_DIR,
  COVERAGE_SUMMARY_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { reportCoverageLanguages } from './report.mts'
import { reportedSuiteSpentMs } from './lane-budget.mts'
import { COVERAGE_SCOPE } from './scope.mts'
import {
  defaultLaneCommandRunner,
  persistLaneSummary,
  runNativeLanes,
} from './native-lanes.mts'
import { combineWithTsLines, rewriteSummaryLines } from './line-totals.mts'
import type { LaneCoverageTotals } from './line-totals.mts'
import type { NativeLanesOutcome } from './native-lanes.mts'
import type { CoverageBudgetPolicy } from './budget-allowances.mts'
const rootPath = REPO_ROOT
const logger = getScriptLogger()

export async function runNativeCoverageLanes(
  tsLines: { coveredLines: number; totalLines: number } | undefined,
  options?:
    | {
        budgetPolicy?: CoverageBudgetPolicy | undefined
        complete?: boolean | undefined
      }
    | undefined,
): Promise<{ exitCode: number; cumulative: LaneCoverageTotals | undefined }> {
  const opts = { __proto__: null, ...options } as typeof options
  const budgetReportPath = path.join(COVERAGE_DIR, 'test-budget-report.json')
  const outcome: NativeLanesOutcome = await runNativeLanes({
    budgetPolicy: opts?.budgetPolicy,
    detailDir: path.join(COVERAGE_DIR, 'lanes'),
    logger,
    repoRoot: rootPath,
    runner: defaultLaneCommandRunner,
    scratchDir: COVERAGE_SCRATCH_DIR,
    speedLane: COVERAGE_SCOPE,
    spentMs: reportedSuiteSpentMs(budgetReportPath),
  })
  if (outcome.spentMs && existsSync(budgetReportPath)) {
    const report = JSON.parse(readFileSync(budgetReportPath, 'utf8')) as Record<
      string,
      unknown
    >
    writeFileSync(
      budgetReportPath,
      JSON.stringify({
        ...report,
        repositoryLaneWallMs: outcome.spentMs,
        suiteWallMs: Object.values(outcome.spentMs).reduce(
          (sum, ms) => sum + ms,
          0,
        ),
      }),
    )
  }
  persistLaneSummary(COVERAGE_DIR, outcome)
  reportCoverageLanguages(outcome.breakdownLines)
  const cumulative =
    outcome.exitCode === 0 && opts?.complete !== false
      ? combineWithTsLines(tsLines, outcome.combined)
      : undefined
  if (cumulative && !COVERAGE_SCOPE) {
    rewriteSummaryLines(COVERAGE_SUMMARY_PATH, cumulative)
  }
  return { exitCode: outcome.exitCode, cumulative }
}
