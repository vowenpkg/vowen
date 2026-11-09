import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/plain-object'

export const MINIMUM_HEADROOM_RUNS = 10

// NIST's t(.95, 9) is 1.833 to three decimals. Rounding up also bounds all larger degrees of freedom.
// https://www.itl.nist.gov/div898/handbook/eda/section3/eda3672.htm
export const CONSERVATIVE_HEADROOM_CRITICAL_VALUE = 1.834

export const HEADROOM_ASSUMPTIONS = [
  'Runs and the next run must be independent and approximately normally distributed under stable conditions.',
  'The command, source, runtime, machine, cache policy, and system load must remain comparable.',
  'These assumptions are not verified by ten observations. This diagnostic does not establish a passing test or coverage gate.',
] as const

export type TestBudgetHeadroomStatus =
  | 'estimated-headroom'
  | 'insufficient-evidence'
  | 'measured-risk'

const HEADROOM_EXIT_CODES = {
  __proto__: null,
  'estimated-headroom': 0,
  'insufficient-evidence': 2,
  'measured-risk': 1,
} as const

const RUNTIME_KEYS = ['executable', 'node', 'v8', 'platform', 'arch']

export interface TestBudgetHeadroomStatistics {
  conservativeCriticalValue: number
  marginMs: number
  meanMs: number
  observedMaxMs: number
  predictionUpperMs: number
  sampleCount: number
  sampleStandardDeviationMs: number
}

export interface TestBudgetHeadroomAssessment {
  assumptions: readonly string[]
  budgetMs: number
  command: string[]
  exitCode: 0 | 1 | 2
  gateEvidence: false
  issues: string[]
  nominalPredictionCoverage: 0.95
  recordedRunCount: number
  timingScope: 'command-wall-time'
  sourceExitCode: number | undefined
  statistics: TestBudgetHeadroomStatistics | undefined
  status: TestBudgetHeadroomStatus
}

export function calculateTestBudgetHeadroom(
  elapsedTimes: readonly number[],
  budgetMs: number,
): TestBudgetHeadroomStatistics | undefined {
  if (
    elapsedTimes.length < MINIMUM_HEADROOM_RUNS ||
    !Number.isFinite(budgetMs) ||
    budgetMs <= 0
  ) {
    return undefined
  }
  let meanMs = 0
  let observedMaxMs = 0
  let squaredDeviations = 0
  for (let index = 0, { length } = elapsedTimes; index < length; index += 1) {
    const elapsed = elapsedTimes[index]!
    if (!Number.isFinite(elapsed) || elapsed <= 0) {
      return undefined
    }
    const delta = elapsed - meanMs
    meanMs += delta / (index + 1)
    squaredDeviations += delta * (elapsed - meanMs)
    observedMaxMs = Math.max(observedMaxMs, elapsed)
  }
  const sampleCount = elapsedTimes.length
  const sampleStandardDeviationMs = Math.sqrt(
    squaredDeviations / (sampleCount - 1),
  )
  // Predict one future observation, so retain the additional 1 inside the root.
  // A confidence bound for the mean would shrink away the next run's variation.
  const predictionUpperMs =
    meanMs +
    CONSERVATIVE_HEADROOM_CRITICAL_VALUE *
      sampleStandardDeviationMs *
      Math.sqrt(1 + 1 / sampleCount)
  const marginMs = budgetMs - predictionUpperMs
  if (
    ![meanMs, sampleStandardDeviationMs, predictionUpperMs, marginMs].every(
      Number.isFinite,
    )
  ) {
    return undefined
  }
  const result = {
    __proto__: null,
    conservativeCriticalValue: CONSERVATIVE_HEADROOM_CRITICAL_VALUE,
    marginMs,
    meanMs,
    observedMaxMs,
    predictionUpperMs,
    sampleCount,
    sampleStandardDeviationMs,
  }
  return result
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function sameCommand(value: unknown, expected: string[]): boolean {
  return (
    stringArray(value) &&
    value.length === expected.length &&
    value.every((part, index) => part === expected[index])
  )
}

function emptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0
}

function stableHeadroomSource(before: unknown, after: unknown): boolean {
  return (
    isPlainObject(before) &&
    isPlainObject(after) &&
    before['complete'] === true &&
    after['complete'] === true &&
    typeof before['revision'] === 'string' &&
    // Git object IDs use exactly 40 hexadecimal SHA-1 digits or 64 SHA-256 digits.
    /^(?:[a-f\d]{40}|[a-f\d]{64})$/u.test(before['revision']) &&
    after['revision'] === before['revision'] &&
    typeof before['digest'] === 'string' &&
    before['digest'].length > 0 &&
    after['digest'] === before['digest']
  )
}

function inspectHeadroomRunCompletion(
  run: Record<string, unknown>,
  label: string,
  issues: string[],
): void {
  if (
    run['exitCode'] !== 0 ||
    run['childExitCode'] !== 0 ||
    (run['childSignal'] !== undefined && run['childSignal'] !== null)
  ) {
    issues.push(
      `${label} did not complete successfully: exit ${String(run['exitCode'])}, child exit ${String(run['childExitCode'])}, signal ${String(run['childSignal'])}.`,
    )
  }
  if (
    !emptyArray(run['profilingArguments']) ||
    !emptyArray(run['profilingNodeOptions']) ||
    run['profilingPreload'] !== undefined ||
    !emptyArray(run['profiles']) ||
    run['workerProfiles'] !== 0 ||
    (run['vitestWorkerProfiles'] !== undefined &&
      run['vitestWorkerProfiles'] !== 0) ||
    !emptyArray(run['diagnostics'])
  ) {
    issues.push(`${label} contains profiling or incomplete-run diagnostics.`)
  }
}

function inspectHeadroomRunIdentity(
  run: Record<string, unknown>,
  expectedCommand: string[],
  runtime: Record<string, unknown>,
  label: string,
  issues: string[],
): void {
  if (!sameCommand(run['executedCommand'], expectedCommand)) {
    issues.push(`${label} did not execute the same requested command.`)
  }
  const runRuntime = run['runtime']
  if (
    runRuntime !== undefined &&
    (!isPlainObject(runRuntime) ||
      RUNTIME_KEYS.some(key => runRuntime[key] !== runtime[key]))
  ) {
    issues.push(`${label} records a different runtime.`)
  }
}

function inspectHeadroomRunDirectory(
  directory: unknown,
  cwd: string,
  directories: Set<string>,
  label: string,
  issues: string[],
): void {
  if (typeof directory !== 'string' || !directory) {
    issues.push(`${label} has no unique artifact directory.`)
    return
  }
  const resolvedDirectory = path.resolve(cwd, directory)
  if (directories.has(resolvedDirectory)) {
    issues.push(`${label} repeats an earlier run's artifact directory.`)
  }
  directories.add(resolvedDirectory)
}

function inspectHeadroomRuns(
  report: Record<string, unknown>,
  command: string[],
  issues: string[],
): number[] {
  const runtime = report['runtime']
  if (
    !isPlainObject(runtime) ||
    RUNTIME_KEYS.some(key => typeof runtime[key] !== 'string' || !runtime[key])
  ) {
    issues.push('The report lacks the runtime identity used for its runs.')
    return []
  }
  const expectedCommand = [...command]
  if (expectedCommand[0] === 'node') {
    expectedCommand[0] = String(runtime['executable'])
  }
  const runs = Array.isArray(report['runs']) ? report['runs'] : []
  const elapsedTimes: number[] = []
  const directories = new Set<string>()
  for (let index = 0, { length } = runs; index < length; index += 1) {
    const run = runs[index]
    const label = `Run ${index + 1}`
    if (!isPlainObject(run)) {
      issues.push(`${label} is not a run record.`)
      continue
    }
    inspectHeadroomRunCompletion(run, label, issues)
    inspectHeadroomRunIdentity(run, expectedCommand, runtime, label, issues)
    inspectHeadroomRunDirectory(
      run['directory'],
      String(report['cwd']),
      directories,
      label,
      issues,
    )
    if (
      typeof run['elapsedMs'] !== 'number' ||
      !Number.isFinite(run['elapsedMs']) ||
      run['elapsedMs'] <= 0
    ) {
      issues.push(`${label} has no finite positive full-command duration.`)
    } else {
      elapsedTimes.push(run['elapsedMs'])
    }
  }
  return elapsedTimes
}

function inspectHeadroomBudget(budgetMs: number, issues: string[]): void {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    issues.push('Supply a positive command wall-time budget.')
  }
}

function inspectHeadroomReportFormat(
  report: Record<string, unknown>,
  issues: string[],
): void {
  if (report['diagnostic'] !== true || report['gateEvidence'] !== false) {
    issues.push('Use a diagnostic report from the keel test profiler.')
  }
  if (
    report['version'] !== 2 ||
    report['mode'] !== 'timing' ||
    report['profilingEnabled'] !== false ||
    report['timingScope'] !== 'command-wall-time'
  ) {
    issues.push(
      'Headroom requires unprofiled timings of the whole requested command.',
    )
  }
  if (report['exitCode'] !== 0) {
    issues.push(
      `The collection exited ${String(report['exitCode'])}. Failed or censored runs cannot be dropped.`,
    )
  }
}

function inspectHeadroomSource(
  report: Record<string, unknown>,
  issues: string[],
): void {
  if (
    !stableHeadroomSource(
      report['sourceStateBefore'],
      report['sourceStateAfter'],
    )
  ) {
    issues.push(
      'Source identity must be complete and unchanged. The collector requires a clean known Git revision.',
    )
  }
  if (
    report['worktreeDirty'] !== false ||
    !isPlainObject(report['sourceStateBefore']) ||
    report['revision'] !== report['sourceStateBefore']['revision']
  ) {
    issues.push(
      'The recorded Git identity must agree with the complete clean source state.',
    )
  }
}

function inspectHeadroomRequest(
  report: Record<string, unknown>,
  command: string[],
  runCount: number,
  issues: string[],
): void {
  if (
    !command.length ||
    !command[0]?.trim() ||
    command.some(part => part.includes('\0')) ||
    typeof report['cwd'] !== 'string' ||
    !report['cwd']
  ) {
    issues.push(
      'The report must identify its requested command and working directory.',
    )
  }
  if (
    !Number.isSafeInteger(report['requestedRuns']) ||
    report['requestedRuns'] !== runCount ||
    runCount < MINIMUM_HEADROOM_RUNS
  ) {
    issues.push(
      `Require every requested run and at least ${MINIMUM_HEADROOM_RUNS} complete comparable runs. Found ${runCount} of ${String(report['requestedRuns'])} requested.`,
    )
  }
}

function headroomStatus(
  statistics: TestBudgetHeadroomStatistics | undefined,
  budgetMs: number,
): TestBudgetHeadroomStatus {
  if (!statistics) {
    return 'insufficient-evidence'
  }
  return statistics.predictionUpperMs >= budgetMs ||
    statistics.observedMaxMs >= budgetMs
    ? 'measured-risk'
    : 'estimated-headroom'
}

export function assessTestBudgetHeadroom(
  input: unknown,
  budgetMs: number,
): TestBudgetHeadroomAssessment {
  const report: Record<string, unknown> = isPlainObject(input)
    ? input
    : { __proto__: null }
  const command = stringArray(report['requestedCommand'])
    ? [...report['requestedCommand']]
    : []
  const runs = Array.isArray(report['runs']) ? report['runs'] : []
  const issues: string[] = []
  inspectHeadroomBudget(budgetMs, issues)
  inspectHeadroomReportFormat(report, issues)
  inspectHeadroomSource(report, issues)
  inspectHeadroomRequest(report, command, runs.length, issues)
  const elapsedTimes = inspectHeadroomRuns(report, command, issues)
  const statistics =
    issues.length === 0
      ? calculateTestBudgetHeadroom(elapsedTimes, budgetMs)
      : undefined
  if (issues.length === 0 && !statistics) {
    issues.push(
      'The observed durations cannot produce finite prediction statistics.',
    )
  }
  const status = headroomStatus(statistics, budgetMs)
  const result = {
    __proto__: null,
    assumptions: HEADROOM_ASSUMPTIONS,
    budgetMs,
    command,
    exitCode: HEADROOM_EXIT_CODES[status],
    gateEvidence: false,
    issues,
    nominalPredictionCoverage: 0.95,
    recordedRunCount: runs.length,
    timingScope: 'command-wall-time',
    sourceExitCode:
      typeof report['exitCode'] === 'number' ? report['exitCode'] : undefined,
    statistics,
    status,
  } as const
  return result
}
