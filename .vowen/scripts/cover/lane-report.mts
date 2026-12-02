import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { LaneTiming } from './lane-budget.mts'
import type { CoverageFileFinal } from '../util/coverage-merge.mts'
import type { SuiteResult } from './run.mts'

export function captureCoverageSuiteReport(config: {
  allowEmpty: boolean
  report: string
  final: string
  scratchFinal: string
  timing: LaneTiming
  target: SuiteResult
  reports: Array<Record<string, CoverageFileFinal>>
}): number {
  const { allowEmpty, report, final, scratchFinal, timing, target, reports } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (!existsSync(report)) {
    target.exitCode = 1
    target.stderr += `Missing test report: ${report}.\n`
    return 0
  }
  const tests = JSON.parse(readFileSync(report, 'utf8')) as {
    numPassedTests: number
    numFailedTests: number
    numTotalTests: number
    testResults: unknown[]
  }
  timing.tests.passed += tests.numPassedTests
  timing.tests.failed += tests.numFailedTests
  timing.tests.total += tests.numTotalTests
  if (tests.numFailedTests > 0) {
    target.exitCode = 1
  }
  timing.artifacts.push(report)
  if (tests.testResults.length === 0) {
    if (!allowEmpty) {
      target.exitCode = 1
      target.stderr += `Coverage report contains no test results: ${report}.\n`
    }
    return 0
  }
  if (!existsSync(scratchFinal)) {
    target.exitCode = 1
    target.stderr += `Missing coverage report: ${scratchFinal}.\n`
    return tests.testResults.length
  }
  const coverage = JSON.parse(readFileSync(scratchFinal, 'utf8')) as Record<
    string,
    CoverageFileFinal
  >
  if (Object.keys(coverage).length === 0) {
    target.exitCode = 1
    target.stderr += `Coverage report measured no source files: ${scratchFinal}.\n`
  }
  reports.push(coverage)
  writeFileSync(final, JSON.stringify(coverage))
  timing.artifacts.push(final)
  return tests.testResults.length
}
