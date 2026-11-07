import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { COVERAGE_METRICS } from './discovery.mts'
import { tallyMergedFile } from '../util/coverage-merge.mts'

import type { CoverageMetricName, CoverThresholds } from './discovery.mts'
import type { CoverageFileFinal } from '../util/coverage-merge.mts'

export interface CoverageMetricTally {
  covered: number
  total: number
}

export interface CoverageGroupResult {
  actual: Record<CoverageMetricName, number>
  files: string[]
  pattern: string
  totals: Record<CoverageMetricName, CoverageMetricTally>
}

function percent(tally: CoverageMetricTally): number {
  return tally.total > 0 ? (tally.covered / tally.total) * 100 : 0
}

function repoRelativeCoveragePath(rootPath: string, file: string): string {
  const normalizedFile = normalizePath(file)
  const normalizedRoot = normalizePath(rootPath)
  return path.posix.isAbsolute(normalizedFile) || path.win32.isAbsolute(file)
    ? normalizePath(path.posix.relative(normalizedRoot, normalizedFile))
    : normalizedFile
}

export function groupThresholdConfigErrors(
  groups: unknown,
  where: string,
): string[] {
  if (groups === undefined) {
    return []
  }
  if (typeof groups !== 'object' || groups === null || Array.isArray(groups)) {
    return [
      `Invalid coverage groups. Where: ${where}. Saw: ${JSON.stringify(groups)}; wanted a glob-keyed object. Fix: declare each source glob with its metric floors.`,
    ]
  }
  const groupEntries = Object.entries(groups)
  if (groupEntries.length === 0) {
    return [
      `Invalid coverage groups. Where: ${where}. Saw: an empty object; wanted at least one source group. Fix: add a glob-keyed threshold block or remove groupThresholds.`,
    ]
  }
  const errors: string[] = []
  for (const [pattern, thresholds] of groupEntries) {
    if (pattern.trim().length === 0) {
      errors.push(
        `Invalid coverage group pattern. Where: ${where}. Saw: an empty pattern; wanted a nonempty repo-relative glob. Fix: name the source files this floor covers.`,
      )
    }
    errors.push(...thresholdBlockErrors(thresholds, where, pattern))
  }
  return errors
}

function thresholdBlockErrors(
  thresholds: unknown,
  where: string,
  pattern: string,
): string[] {
  if (
    typeof thresholds !== 'object' ||
    thresholds === null ||
    Array.isArray(thresholds)
  ) {
    return [
      `Invalid coverage group thresholds. Where: ${where}[${JSON.stringify(pattern)}]. Saw: ${JSON.stringify(thresholds)}; wanted a metric-keyed object. Fix: declare coverage metric floors for this group.`,
    ]
  }
  const entries = Object.entries(thresholds)
  if (entries.length === 0) {
    return [
      `Invalid coverage group thresholds. Where: ${where}[${JSON.stringify(pattern)}]. Saw: no metrics; wanted at least one coverage metric. Fix: add a branches, functions, lines, or statements floor.`,
    ]
  }
  const errors: string[] = []
  for (const [metric, value] of entries) {
    if (!(COVERAGE_METRICS as readonly string[]).includes(metric)) {
      errors.push(
        `Unknown coverage threshold key ${JSON.stringify(metric)}. Where: ${where}[${JSON.stringify(pattern)}]. Saw: ${JSON.stringify(metric)}; wanted one of: ${COVERAGE_METRICS.join(', ')}. Fix: use a supported plural metric name.`,
      )
    } else if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 100
    ) {
      errors.push(
        `Invalid coverage threshold. Where: ${where}[${JSON.stringify(pattern)}].${metric}. Saw: ${JSON.stringify(value)}; wanted a finite number from 0 through 100. Fix: set a valid percentage floor.`,
      )
    }
  }
  return errors
}

export function measureCoverageGroups(
  rootPath: string,
  report: Readonly<Record<string, CoverageFileFinal>>,
  groups: Readonly<Record<string, CoverThresholds>>,
): CoverageGroupResult[] {
  const normalized = Object.entries(report)
    .map(
      ([file, entry]) =>
        [repoRelativeCoveragePath(rootPath, file), entry] as const,
    )
    .toSorted((a, b) => a[0].localeCompare(b[0]))
  return Object.keys(groups)
    .toSorted()
    .map(pattern => {
      const files = normalized.filter(([file]) =>
        path.matchesGlob(file, pattern),
      )
      const totals = {
        branches: { covered: 0, total: 0 },
        functions: { covered: 0, total: 0 },
        lines: { covered: 0, total: 0 },
        statements: { covered: 0, total: 0 },
      }
      for (const [, entry] of files) {
        const tally = tallyMergedFile(entry, undefined)
        totals.branches.covered += tally.coveredBranches
        totals.branches.total += tally.totalBranches
        totals.functions.covered += tally.coveredFunctions
        totals.functions.total += tally.totalFunctions
        totals.lines.covered += tally.coveredLines
        totals.lines.total += tally.totalLines
        totals.statements.covered += tally.coveredStatements
        totals.statements.total += tally.totalStatements
      }
      return {
        __proto__: null,
        actual: {
          branches: percent(totals.branches),
          functions: percent(totals.functions),
          lines: percent(totals.lines),
          statements: percent(totals.statements),
        },
        files: files.map(([file]) => file),
        pattern,
        totals,
      }
    })
}

export function groupThresholdFailures(
  rootPath: string,
  report: Readonly<Record<string, CoverageFileFinal>> | undefined,
  groups: Readonly<Record<string, CoverThresholds>> | undefined,
): string[] {
  if (!groups) {
    return []
  }
  if (!report) {
    return ['group coverage unavailable — cannot verify grouped thresholds']
  }
  const results = measureCoverageGroups(rootPath, report, groups)
  const failures: string[] = []
  for (const result of results) {
    if (result.files.length === 0) {
      failures.push(
        `${result.pattern}: no coverage records matched the configured group`,
      )
      continue
    }
    const thresholds = groups[result.pattern]!
    for (const metric of COVERAGE_METRICS) {
      const minimum = thresholds[metric]
      if (minimum !== undefined && result.actual[metric] < minimum) {
        failures.push(
          `${result.pattern} ${metric} ${result.actual[metric].toFixed(2)}% < ${minimum}%`,
        )
      }
    }
  }
  return failures
}
