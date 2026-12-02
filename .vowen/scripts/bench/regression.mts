#!/usr/bin/env node
/**
 * @file Validate benchmark medians against `data/perf-baselines.json` under the
 *   `> 3%` critical-analysis regression threshold, with optional `--update`
 *   baseline ratcheting.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { DEFAULT_MAX_REGRESSION_PCT } from './comparison.mts'

export { DEFAULT_MAX_REGRESSION_PCT }
export const DEFAULT_BASELINE_PATH = 'data/perf-baselines.json'

export interface PerfBaselines {
  schemaVersion: number
  maxRegressionPct: number
  unit: string
  metrics: Record<string, number>
}

export type MetricStatus = 'investigate' | 'improvement' | 'within-budget'

export interface MetricComparison {
  metric: string
  baseline: number
  measured: number
  deltaPct: number
  status: MetricStatus
}

export interface PerfRegressionReport {
  passed: boolean
  maxRegressionPct: number
  checked: MetricComparison[]
  investigate: MetricComparison[]
  improvements: MetricComparison[]
  withinBudget: MetricComparison[]
}

export interface PerfRegressionCliOptions {
  baseline: string
  input: string | null
  metrics: Record<string, number>
  maxRegressionPct: number | null
  update: boolean
  force: boolean
  allowEmpty: boolean
  json: boolean
}

export interface PerfRegressionRunResult {
  report: PerfRegressionReport
  unit: string
  updated: boolean
  exitCode: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertNonNegativeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(
      `Invalid ${label}. Where: bench/regression. Saw ${String(value)}, wanted a finite non-negative number. Fix: provide a valid non-negative measurement.`,
    )
  }
  return value
}

export function parseMetricOverride(raw: string): [string, number] {
  const eqIndex = raw.indexOf('=')
  if (eqIndex <= 0) {
    throw new RangeError(
      `Invalid metric override. Where: --metric. Saw "${raw}", wanted "<key=value>". Fix: pass a metric name and value separated by "=".`,
    )
  }
  const key = raw.slice(0, eqIndex).trim()
  const valueText = raw.slice(eqIndex + 1).trim()
  if (!key || !valueText) {
    throw new RangeError(
      `Invalid metric override. Where: --metric. Saw "${raw}", wanted "<key=value>". Fix: provide both a metric name and numeric value.`,
    )
  }
  const parsed = Number(valueText)
  assertNonNegativeNumber(parsed, `metric value for "${key}"`)
  return [key, parsed]
}

function takeFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const arg = argv[index]!
  const eqPrefix = `${flag}=`
  if (arg.startsWith(eqPrefix)) {
    const value = arg.slice(eqPrefix.length)
    if (!value) {
      throw new RangeError(
        `Missing flag value. Where: ${flag}. Saw empty value, wanted a non-empty argument. Fix: supply a value after "${flag}=".`,
      )
    }
    return { value, nextIndex: index }
  }
  const next = argv[index + 1]
  if (!next || next.startsWith('--')) {
    throw new RangeError(
      `Missing flag value. Where: ${flag}. Saw no value, wanted an argument. Fix: pass a value after ${flag}.`,
    )
  }
  return { value: next, nextIndex: index + 1 }
}

function applyValueFlag(
  argv: readonly string[],
  index: number,
  options: PerfRegressionCliOptions,
): number | null {
  const arg = argv[index]!
  if (arg === '--baseline' || arg.startsWith('--baseline=')) {
    const taken = takeFlagValue(argv, index, '--baseline')
    options.baseline = taken.value
    return taken.nextIndex
  }
  if (arg === '--input' || arg.startsWith('--input=')) {
    const taken = takeFlagValue(argv, index, '--input')
    options.input = taken.value
    return taken.nextIndex
  }
  if (arg === '--metric' || arg.startsWith('--metric=')) {
    const taken = takeFlagValue(argv, index, '--metric')
    const [key, value] = parseMetricOverride(taken.value)
    options.metrics[key] = value
    return taken.nextIndex
  }
  if (
    arg === '--max-regression-pct' ||
    arg.startsWith('--max-regression-pct=')
  ) {
    const taken = takeFlagValue(argv, index, '--max-regression-pct')
    const parsed = Number(taken.value)
    assertNonNegativeNumber(parsed, '--max-regression-pct')
    options.maxRegressionPct = parsed
    return taken.nextIndex
  }
  return null
}

export function parseRegressionArgs(
  argv: readonly string[],
): PerfRegressionCliOptions {
  const options: PerfRegressionCliOptions = {
    baseline: DEFAULT_BASELINE_PATH,
    input: null,
    metrics: {},
    maxRegressionPct: null,
    update: false,
    force: false,
    allowEmpty: false,
    json: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const nextIndex = applyValueFlag(argv, i, options)
    if (nextIndex !== null) {
      i = nextIndex
      continue
    }
    const arg = argv[i]!
    if (arg === '--update') {
      options.update = true
    } else if (arg === '--force') {
      options.force = true
    } else if (arg === '--allow-empty') {
      options.allowEmpty = true
    } else if (arg === '--json') {
      options.json = true
    } else {
      throw new RangeError(
        `Unknown CLI option. Where: bench/regression. Saw "${arg}", wanted a supported flag. Fix: run with --help to see supported options.`,
      )
    }
  }

  return options
}

export function loadPerfBaselines(baselinePath: string): PerfBaselines {
  if (!existsSync(baselinePath)) {
    throw new Error(
      `Baseline file not found. Where: ${baselinePath}. Saw missing file, wanted a JSON baseline map. Fix: create the baseline file or pass --baseline <path>.`,
    )
  }
  const raw = JSON.parse(readFileSync(baselinePath, 'utf8')) as unknown
  if (!isRecord(raw) || !isRecord(raw['metrics'])) {
    throw new Error(
      `Invalid baseline file. Where: ${baselinePath}. Saw malformed JSON root, wanted an object with a "metrics" map. Fix: store benchmark medians under a top-level "metrics" object.`,
    )
  }
  const metrics: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw['metrics'])) {
    metrics[key] = assertNonNegativeNumber(value, `baseline metric "${key}"`)
  }
  const maxRegressionPct =
    raw['maxRegressionPct'] === undefined
      ? DEFAULT_MAX_REGRESSION_PCT
      : assertNonNegativeNumber(raw['maxRegressionPct'], 'maxRegressionPct')
  const schemaVersion =
    typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 1
  const unit = typeof raw['unit'] === 'string' ? raw['unit'] : 'ms'
  return { schemaVersion, maxRegressionPct, unit, metrics }
}

function extractNumericEntries(
  source: Record<string, unknown>,
): Record<string, number> {
  const extracted: Record<string, number> = {}
  for (const [key, rawValue] of Object.entries(source)) {
    if (isRecord(rawValue) && 'medianMs' in rawValue) {
      extracted[key] = assertNonNegativeNumber(
        rawValue['medianMs'],
        `measured metric "${key}"`,
      )
    } else if (isRecord(rawValue) && 'median' in rawValue) {
      extracted[key] = assertNonNegativeNumber(
        rawValue['median'],
        `measured metric "${key}"`,
      )
    } else {
      extracted[key] = assertNonNegativeNumber(
        rawValue,
        `measured metric "${key}"`,
      )
    }
  }
  return extracted
}

export function extractMeasuredMetrics(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) {
    throw new RangeError(
      'Invalid measured input. Where: bench/regression. Saw non-object JSON, wanted an object of metrics. Fix: pass a JSON object with a "metrics" or "results" map.',
    )
  }
  if ('metrics' in raw) {
    if (!isRecord(raw['metrics'])) {
      throw new RangeError(
        'Invalid measured metrics field. Where: bench/regression. Saw non-object "metrics", wanted a key-to-number map. Fix: record numeric medians under "metrics".',
      )
    }
    return extractNumericEntries(raw['metrics'])
  }
  if (isRecord(raw['results'])) {
    return extractNumericEntries(raw['results'])
  }
  return extractNumericEntries(raw)
}

function evaluateMetricDelta(
  baselineValue: number,
  measuredValue: number,
  maxRegressionPct: number,
): { deltaPct: number; status: MetricStatus } {
  if (baselineValue === 0) {
    return measuredValue === 0
      ? { deltaPct: 0, status: 'within-budget' }
      : { deltaPct: Number.POSITIVE_INFINITY, status: 'investigate' }
  }
  const rawPct = ((measuredValue - baselineValue) / baselineValue) * 100
  const deltaPct = Math.round(rawPct * 1e6) / 1e6
  if (deltaPct > maxRegressionPct) {
    return { deltaPct, status: 'investigate' }
  }
  if (deltaPct < 0) {
    return { deltaPct, status: 'improvement' }
  }
  return { deltaPct, status: 'within-budget' }
}

export function comparePerfMetrics(
  baselines: Readonly<Record<string, number>>,
  measured: Readonly<Record<string, number>>,
  maxRegressionPct = DEFAULT_MAX_REGRESSION_PCT,
  allowEmpty = false,
): PerfRegressionReport {
  assertNonNegativeNumber(maxRegressionPct, 'maxRegressionPct')
  const checked: MetricComparison[] = []
  const investigate: MetricComparison[] = []
  const improvements: MetricComparison[] = []
  const withinBudget: MetricComparison[] = []

  for (const metric of Object.keys(measured).toSorted()) {
    if (!Object.hasOwn(baselines, metric)) {
      continue
    }
    const baselineValue = baselines[metric]!
    const measuredValue = measured[metric]!
    const { deltaPct, status } = evaluateMetricDelta(
      baselineValue,
      measuredValue,
      maxRegressionPct,
    )
    const entry: MetricComparison = {
      metric,
      baseline: baselineValue,
      measured: measuredValue,
      deltaPct,
      status,
    }
    checked.push(entry)
    if (status === 'investigate') {
      investigate.push(entry)
    } else if (status === 'improvement') {
      improvements.push(entry)
    } else {
      withinBudget.push(entry)
    }
  }

  const passed = investigate.length === 0 && (checked.length > 0 || allowEmpty)
  return {
    passed,
    maxRegressionPct,
    checked,
    investigate,
    improvements,
    withinBudget,
  }
}

export function formatDeltaPct(deltaPct: number): string {
  if (!Number.isFinite(deltaPct)) {
    return '+Inf%'
  }
  const sign = deltaPct > 0 ? '+' : ''
  return `${sign}${deltaPct.toFixed(2)}%`
}

export function formatComparisonTable(
  entries: readonly MetricComparison[],
  unit = 'ms',
): string {
  const headers = [
    'Metric',
    `Baseline (${unit})`,
    `Measured (${unit})`,
    'Delta',
  ]
  const rows = entries.map(entry => [
    entry.metric,
    entry.baseline.toFixed(3),
    entry.measured.toFixed(3),
    formatDeltaPct(entry.deltaPct),
  ])
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map(row => row[column]!.length)),
  )
  const formatRow = (cells: readonly string[]): string =>
    cells
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column]!)
          : cell.padStart(widths[column]!),
      )
      .join('  ')
  const divider = widths.map(width => '-'.repeat(width)).join('  ')
  return [formatRow(headers), divider, ...rows.map(formatRow)].join('\n')
}

export function runPerfRegressionCheck(
  options: PerfRegressionCliOptions,
  rootDir = process.cwd(),
): PerfRegressionRunResult {
  const baselineAbs = path.resolve(rootDir, options.baseline)
  const baselineData = loadPerfBaselines(baselineAbs)
  const maxRegressionPct =
    options.maxRegressionPct ?? baselineData.maxRegressionPct

  const measured: Record<string, number> = {}
  if (options.input) {
    const inputAbs = path.resolve(rootDir, options.input)
    if (!existsSync(inputAbs)) {
      throw new Error(
        `Input file not found. Where: ${inputAbs}. Saw missing file, wanted a JSON benchmark report. Fix: pass an existing --input path.`,
      )
    }
    const rawInput = JSON.parse(readFileSync(inputAbs, 'utf8')) as unknown
    Object.assign(measured, extractMeasuredMetrics(rawInput))
  }
  Object.assign(measured, options.metrics)

  const report = comparePerfMetrics(
    baselineData.metrics,
    measured,
    maxRegressionPct,
    options.allowEmpty,
  )

  let updated = false
  if (
    options.update &&
    report.checked.length > 0 &&
    (report.passed || options.force)
  ) {
    const nextMetrics = { ...baselineData.metrics }
    for (const entry of report.checked) {
      nextMetrics[entry.metric] = entry.measured
    }
    const nextBaselines: PerfBaselines = {
      schemaVersion: baselineData.schemaVersion,
      maxRegressionPct: baselineData.maxRegressionPct,
      unit: baselineData.unit,
      metrics: nextMetrics,
    }
    mkdirSync(path.dirname(baselineAbs), { recursive: true })
    writeFileSync(
      baselineAbs,
      `${JSON.stringify(nextBaselines, null, 2)}\n`,
      'utf8',
    )
    updated = true
  }

  const exitCode = report.passed || updated ? 0 : 1
  return { report, unit: baselineData.unit, updated, exitCode }
}

export function runPerfRegressionCli(
  argv: readonly string[],
  rootDir = process.cwd(),
): number {
  const options = parseRegressionArgs(argv)
  const result = runPerfRegressionCheck(options, rootDir)
  const { report, unit, updated, exitCode } = result

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return exitCode
  }

  if (report.investigate.length > 0) {
    process.stderr.write(
      `INVESTIGATE: ${report.investigate.length} metric(s) regressed by more than ${report.maxRegressionPct}%:\n` +
        `${formatComparisonTable(report.investigate, unit)}\n` +
        'Analyze the cause to salvage and improve the optimization, document a justified exception, or revert before updating baselines.\n',
    )
    if (updated) {
      process.stdout.write(
        `Updated baselines in ${options.baseline} (--force).\n`,
      )
    }
    return exitCode
  }

  if (report.checked.length === 0) {
    if (options.allowEmpty) {
      process.stdout.write('OK: 0 benchmark metrics checked (--allow-empty).\n')
      return 0
    }
    process.stderr.write(
      'FAIL: no tracked benchmark metrics matched baseline (pass --input or --metric, or --allow-empty).\n',
    )
    return 1
  }

  process.stdout.write(
    `OK: ${report.checked.length} metric(s) within <= ${report.maxRegressionPct}% regression threshold (${report.improvements.length} improved, ${report.withinBudget.length} within budget).\n` +
      `${formatComparisonTable(report.checked, unit)}\n`,
  )
  if (updated) {
    process.stdout.write(`Updated baselines in ${options.baseline}.\n`)
  }
  return exitCode
}

const meta: ScriptMeta = {
  describe:
    'Validate benchmark medians against data/perf-baselines.json under the > 3% critical-analysis regression threshold',
  help: 'Usage: node .vowen/scripts/bench/regression.mts [--baseline <path>] [--input <path>] [--metric <key=value>]... [--max-regression-pct <num>] [--update] [--force] [--allow-empty] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runPerfRegressionCli, meta)
}
