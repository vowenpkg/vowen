import { performance } from 'node:perf_hooks'
import type { CapacityBudget } from '../test/runtime/budget.mts'
import { MAX_CAPACITY_TIMEOUT_MS } from '../test/runtime/budget.mts'
import {
  readCoverageBudgets,
  resolveCoverageBudgets,
} from './budget-allowances.mts'
import type {
  CoverageBudgetAllowance,
  CoverageBudgetPolicy,
} from './budget-allowances.mts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TestLane } from '../constants/test-budget.mts'
import { mergeFileFinal } from '../util/coverage-merge.mts'
import type { CoverageFileFinal } from '../util/coverage-merge.mts'
import type { SuiteResult } from './run.mts'
import { strictDeleteSync } from '../fs/strict.mts'
import { captureCoverageSuiteReport } from './lane-report.mts'
import type { CoveragePartition } from './shard/partitions.mts'

export interface CoverageCapacitySession {
  refresh(args?: readonly string[] | undefined): Promise<CapacityBudget>
  budget(baseMs: number): CapacityBudget
}

export function capacityCoveragePolicy(
  policy: CoverageBudgetPolicy,
  options: { capacity?: CoverageCapacitySession | undefined } = {},
): CoverageBudgetPolicy {
  const capacity = options.capacity
  if (!capacity) {
    return policy
  }
  return {
    ...policy,
    effectiveMs: {
      fast:
        policy.allowances.fast?.maxMs ??
        capacity.budget(policy.effectiveMs.fast).effectiveMs,
      mid:
        policy.allowances.mid?.maxMs ??
        capacity.budget(policy.effectiveMs.mid).effectiveMs,
      slow:
        policy.allowances.slow?.maxMs ??
        capacity.budget(policy.effectiveMs.slow).effectiveMs,
    },
  }
}

export interface LaneTiming {
  runtimeMaxMs?: number | undefined
  capacity?: Array<CapacityBudget & { suite: string }> | undefined
  targetBudgetMs?: number | undefined
  allowance?: CoverageBudgetAllowance | undefined
  lane: TestLane
  budgetMs: number
  wallMs: number
  status: 'passed' | 'failed' | 'timedOut' | 'notApplicable'
  tests: { passed: number; failed: number; total: number }
  artifacts: string[]
}

export class SuiteBudget {
  readonly used: Partial<Record<TestLane, number>> = {}
  readonly originalTotalMs: number
  readonly originalPolicy: CoverageBudgetPolicy
  readonly runtimeMaxMs: number | undefined
  readonly capacity: CoverageCapacitySession | undefined
  readonly startedAt: number
  constructor(
    totalMs: number,
    fastMs: number,
    options?:
      | {
          policy?: CoverageBudgetPolicy | undefined
          capacity?: CoverageCapacitySession | undefined
          startedAt?: number | undefined
          runtimeMaxMs?: number | undefined
        }
      | undefined,
  ) {
    const opts = { __proto__: null, ...options } as typeof options
    this.originalTotalMs = totalMs
    this.runtimeMaxMs = opts?.runtimeMaxMs
    if (
      this.runtimeMaxMs !== undefined &&
      (!Number.isSafeInteger(this.runtimeMaxMs) ||
        this.runtimeMaxMs <= 0 ||
        this.runtimeMaxMs > MAX_CAPACITY_TIMEOUT_MS)
    ) {
      throw new RangeError(
        `Invalid coverage runtime maximum. Where: suite budget. Saw: ${this.runtimeMaxMs}; wanted a positive integer up to ${MAX_CAPACITY_TIMEOUT_MS} milliseconds. Fix: pass --max-ms within the Node timer range.`,
      )
    }
    this.capacity = opts?.capacity
    this.startedAt = opts?.startedAt ?? performance.now()
    this.originalPolicy =
      opts?.policy ?? resolveCoverageBudgets({ configuredFast: fastMs })
  }
  get totalMs(): number {
    if (this.runtimeMaxMs !== undefined) {
      return this.runtimeMaxMs
    }
    if (!this.capacity) {
      return this.originalTotalMs
    }
    const capacityTotal = this.capacity.budget(this.originalTotalMs).effectiveMs
    return Math.max(
      capacityTotal,
      ...Object.values(this.originalPolicy.allowances).map(
        allowance => allowance.maxMs,
      ),
    )
  }
  get policy(): CoverageBudgetPolicy {
    if (this.runtimeMaxMs !== undefined) {
      return {
        ...this.originalPolicy,
        effectiveMs: {
          fast: this.runtimeMaxMs,
          mid: this.runtimeMaxMs,
          slow: this.runtimeMaxMs,
        },
      }
    }
    return capacityCoveragePolicy(this.originalPolicy, {
      capacity: this.capacity,
    })
  }
  async refresh(args?: readonly string[] | undefined): Promise<void> {
    await this.capacity?.refresh(args)
  }
  remainingRunMs(now = performance.now()): number {
    return Math.max(0, this.totalMs - Math.max(0, now - this.startedAt))
  }
  remaining(lane: TestLane): number {
    const totalUsed = Object.values(this.used).reduce((sum, ms) => sum + ms, 0)
    return Math.min(
      this.totalMs - totalUsed,
      this.policy.effectiveMs[lane] - (this.used[lane] ?? 0),
    )
  }
  record(lane: TestLane, elapsedMs: number): void {
    this.used[lane] = (this.used[lane] ?? 0) + elapsedMs
  }
}

export function mergeLaneReports(
  reports: ReadonlyArray<Record<string, CoverageFileFinal>>,
): Record<string, CoverageFileFinal> {
  const merged: Record<string, CoverageFileFinal> = {}
  for (let i = 0, { length } = reports; i < length; i += 1) {
    const report = reports[i]!
    for (const [file, entry] of Object.entries(report)) {
      merged[file] = mergeFileFinal(merged[file], entry)
    }
  }
  return merged
}

export function readDeclaredLanes(
  root: string,
): Partial<Record<TestLane, string[]>> {
  for (const file of ['.config/repo/vowen.json', '.vowen.json']) {
    const filename = path.join(root, file)
    if (existsSync(filename)) {
      const settings = JSON.parse(readFileSync(filename, 'utf8')) as {
        vitest?:
          | { lanes?: Partial<Record<TestLane, string[]>> | undefined }
          | undefined
      }
      return settings.vitest?.lanes ?? {}
    }
  }
  return {}
}

export function createSuiteBudget(
  root: string,
  totalMs: number,
  options?:
    | {
        policy?: CoverageBudgetPolicy | undefined
        capacity?: CoverageCapacitySession | undefined
        startedAt?: number | undefined
        runtimeMaxMs?: number | undefined
      }
    | undefined,
): SuiteBudget {
  const opts = { __proto__: null, ...options } as typeof options
  const policy = opts?.policy ?? readCoverageBudgets(root)
  return new SuiteBudget(totalMs, policy.baseMs.fast, { ...opts, policy })
}

export function reportedSuiteSpentMs(
  filename: string,
): Partial<Record<TestLane, number>> {
  if (!existsSync(filename)) {
    return {}
  }
  const report = JSON.parse(readFileSync(filename, 'utf8')) as {
    lanes?: LaneTiming[] | undefined
  }
  const spent: Partial<Record<TestLane, number>> = {}
  for (const row of report.lanes ?? []) {
    if (
      (row.lane === 'fast' || row.lane === 'mid' || row.lane === 'slow') &&
      Number.isFinite(row.wallMs) &&
      row.wallMs >= 0
    ) {
      spent[row.lane] = (spent[row.lane] ?? 0) + row.wallMs
    }
  }
  return spent
}

interface InstrumentedConfig {
  allowFilteredEmptySuites?: boolean | undefined
  emptyShardPartitions?: readonly CoveragePartition[] | undefined
  root: string
  outputDir: string
  lanes: readonly TestLane[]
  budget: SuiteBudget
  mainArgs: string[]
  isolatedArgs?: string[] | undefined
  scratchFinal: string
  run: (
    args: string[],
    lane: TestLane,
    timeoutMs: number,
    suite: string,
  ) => Promise<SuiteResult>
  now?: (() => number) | undefined
  onTimingsUpdated?: ((timings: readonly LaneTiming[]) => void) | undefined
}

async function executeInstrumentedSuite(
  config: InstrumentedConfig,
  state: {
    suite: string
    args: string[]
    lane: TestLane
    timing: LaneTiming
    target: SuiteResult
    reports: Array<Record<string, CoverageFileFinal>>
  },
): Promise<number> {
  const { suite, args, lane, timing } = {
    __proto__: null,
    ...state,
  } as typeof state
  const now = config.now ?? (() => performance.now())
  const report = path.join(config.outputDir, `tests.${lane}.${suite}.json`)
  const final = path.join(
    config.outputDir,
    `coverage-final.${lane}.${suite}.json`,
  )
  clearInstrumentedOutputs([report, final, config.scratchFinal])
  await config.budget.refresh(args)
  timing.budgetMs = config.budget.policy.effectiveMs[lane]
  if (config.budget.capacity) {
    timing.capacity ??= []
    timing.capacity.push({
      ...config.budget.capacity.budget(
        config.budget.originalPolicy.effectiveMs[lane],
      ),
      suite,
    })
  }
  const started = now()
  const allowance = config.budget.remaining(lane)
  const reporters = collectReporterArguments(args)
  const result = await config.run(
    [
      ...args,
      ...(config.allowFilteredEmptySuites ? ['--passWithNoTests'] : []),
      ...(reporters.length ? [] : ['--reporter=default']),
      ...(reporters.includes('json') ? [] : ['--reporter=json']),
      `--outputFile=${report}`,
    ],
    lane,
    allowance,
    suite,
  )
  const elapsed = Math.max(0, now() - started)
  if (elapsed > allowance) {
    result.timedOut = true
    result.exitCode = 1
  }
  config.budget.record(lane, elapsed)
  timing.wallMs += elapsed
  const logPath = path.join(config.outputDir, `suite.${lane}.${suite}.log`)
  timing.artifacts.push(logPath)
  const target: SuiteResult = { ...result }
  const files = captureCoverageSuiteReport({
    allowEmpty: suiteAllowsEmpty(config, lane, suite),
    report,
    final,
    scratchFinal: config.scratchFinal,
    timing,
    target,
    reports: state.reports,
  })
  writeFileSync(logPath, `${target.stdout}\n${target.stderr}`)
  state.target.stdout += target.stdout
  state.target.stderr += target.stderr
  state.target.exitCode ||= target.exitCode
  state.target.timedOut ||= target.timedOut
  timing.status = result.timedOut
    ? 'timedOut'
    : target.exitCode || timing.status === 'failed'
      ? 'failed'
      : 'passed'
  return files
}

function suiteAllowsEmpty(
  config: InstrumentedConfig,
  lane: TestLane,
  suite: string,
): boolean {
  return (
    config.allowFilteredEmptySuites === true ||
    (config.emptyShardPartitions?.some(
      partition => partition.lane === lane && partition.suite === suite,
    ) ??
      false)
  )
}

function collectReporterArguments(
  args: readonly string[],
): Array<string | undefined> {
  return args.flatMap((arg, index) => {
    if (arg === '--reporter') {
      return [args[index + 1]]
    }
    return arg.startsWith('--reporter=')
      ? [arg.slice('--reporter='.length)]
      : []
  })
}

function clearInstrumentedOutputs(paths: readonly string[]): void {
  for (const old of paths) {
    if (existsSync(old)) {
      strictDeleteSync(old, { base: path.dirname(old) })
    }
  }
}

function finishLane(
  files: number,
  timing: LaneTiming,
  target: SuiteResult,
  config: Pick<
    InstrumentedConfig,
    'allowFilteredEmptySuites' | 'emptyShardPartitions' | 'isolatedArgs'
  >,
): void {
  if (files === 0 && timing.status === 'passed') {
    timing.status = 'notApplicable'
    if (
      !config.allowFilteredEmptySuites &&
      timing.lane !== 'fast' &&
      !['main', ...(config.isolatedArgs ? ['isolated'] : [])].every(suite =>
        config.emptyShardPartitions?.some(
          partition =>
            partition.lane === timing.lane && partition.suite === suite,
        ),
      )
    ) {
      timing.status = 'failed'
      target.exitCode = 1
      target.stderr += `Configured ${timing.lane} lane selected no tests.\n`
    }
  }
  if (files > 0 && timing.tests.passed === 0 && timing.tests.failed === 0) {
    timing.status = 'failed'
    target.exitCode = 1
    target.stderr += `${timing.lane} lane executed no test cases.\n`
  }
}

function laneApplies(
  lane: TestLane,
  declared: Partial<Record<TestLane, string[]>>,
): boolean {
  return lane === 'fast' || Boolean(declared[lane]?.length)
}

export async function runInstrumentedLanes(
  config: InstrumentedConfig,
): Promise<{
  main: SuiteResult
  isolated?: SuiteResult | undefined
  lanes: LaneTiming[]
}> {
  const declared = readDeclaredLanes(config.root)
  const timings: LaneTiming[] = []
  const merged: Record<string, Array<Record<string, CoverageFileFinal>>> = {
    main: [],
    isolated: [],
  }
  const results: Record<string, SuiteResult> = {
    main: { exitCode: 0, stdout: '', stderr: '' },
    isolated: { exitCode: 0, stdout: '', stderr: '' },
  }
  for (const lane of config.lanes) {
    const timing: LaneTiming = {
      runtimeMaxMs: config.budget.runtimeMaxMs,
      lane,
      budgetMs: config.budget.policy.effectiveMs[lane],
      targetBudgetMs: config.budget.policy.baseMs[lane],
      allowance: config.budget.policy.allowances[lane],
      wallMs: 0,
      status: 'notApplicable',
      tests: { passed: 0, failed: 0, total: 0 },
      artifacts: [],
    }
    timings.push(timing)
    if (!laneApplies(lane, declared)) {
      continue
    }
    const suites = [
      ['main', config.mainArgs],
      ...(config.isolatedArgs ? [['isolated', config.isolatedArgs]] : []),
    ] as Array<[string, string[]]>
    let files = 0
    for (const [suite, args] of suites) {
      files += await executeInstrumentedSuite(config, {
        suite,
        args,
        lane,
        timing,
        target: results[suite]!,
        reports: merged[suite]!,
      })
      config.onTimingsUpdated?.(timings)
      if (timing.status === 'timedOut') {
        break
      }
    }
    finishLane(files, timing, results['main']!, config)
    if (timing.status === 'timedOut') {
      break
    }
  }
  if (
    config.allowFilteredEmptySuites &&
    !timings.some(({ tests }) => tests.passed + tests.failed > 0)
  ) {
    results['main']!.exitCode = 1
    results['main']!.stderr += 'Coverage filter selected no tests.\n'
  }
  for (let i = 0, { length } = timings; i < length; i += 1) {
    const timing = timings[i]!
    timing.wallMs = config.budget.used[timing.lane] ?? 0
  }
  mkdirSync(config.outputDir, { recursive: true })
  for (const suite of ['main', 'isolated']) {
    if (merged[suite]!.length > 0) {
      writeFileSync(
        path.join(config.outputDir, `coverage-final.${suite}.json`),
        JSON.stringify(mergeLaneReports(merged[suite]!)),
      )
    }
  }
  return {
    main: results['main']!,
    ...(config.isolatedArgs ? { isolated: results['isolated']! } : {}),
    lanes: timings,
  }
}
