#!/usr/bin/env node
/**
 * @file Enforce performance regression baseline hygiene under code-is-law:
 *   keep `perf-baselines.json` in `data/perf-baselines.json`, validate its
 *   JSON schema and non-negative finite metrics, and prevent loosening
 *   `maxRegressionPct` above the `3%` critical-analysis ceiling.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  getGitTrackedFiles,
  toPosix,
} from './shared.mts'

export const DEFAULT_PERF_BASELINES_PATH = 'data/perf-baselines.json'
export const MAX_ALLOWED_REGRESSION_PCT = 3

export interface PerfBaselineViolation {
  file: string
  rule:
    | 'misplaced-perf-baseline'
    | 'invalid-perf-baseline'
    | 'excessive-regression-threshold'
  message: string
}

export interface PerfBaselinesSummary {
  ok: boolean
  checkedBaselines: number
  violations: PerfBaselineViolation[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function listBaselineCandidates(rootDir: string): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const matches = index.byBase.get('perf-baselines.json')
    return matches ? [...matches].toSorted() : []
  }
  const tracked = getGitTrackedFiles(rootDir)
  if (tracked) {
    return tracked.filter(
      rel =>
        rel === 'perf-baselines.json' || rel.endsWith('/perf-baselines.json'),
    )
  }
  const files: string[] = []
  collectFiles(
    rootDir,
    rootDir,
    rel => path.posix.basename(rel) === 'perf-baselines.json',
    files,
    true,
  )
  return files.toSorted()
}

function validateMetricsMap(
  relPath: string,
  metrics: unknown,
  violations: PerfBaselineViolation[],
): void {
  if (!isRecord(metrics)) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Baseline "${relPath}" must define a "metrics" object map.`,
    })
    return
  }
  const entries = Object.entries(metrics)
  if (entries.length === 0) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Baseline "${relPath}" has an empty "metrics" map.`,
    })
    return
  }
  for (const [key, value] of entries) {
    if (!key.trim()) {
      violations.push({
        file: relPath,
        rule: 'invalid-perf-baseline',
        message: `Baseline "${relPath}" contains an empty metric key.`,
      })
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      violations.push({
        file: relPath,
        rule: 'invalid-perf-baseline',
        message: `Metric "${key}" in "${relPath}" must be a finite non-negative number.`,
      })
    }
  }
}

export function validatePerfBaselineContent(
  relPath: string,
  rawText: string,
  maxAllowedPct = MAX_ALLOWED_REGRESSION_PCT,
): PerfBaselineViolation[] {
  const violations: PerfBaselineViolation[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Invalid JSON in "${relPath}": ${String(error)}`,
    })
    return violations
  }

  if (!isRecord(parsed)) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Baseline "${relPath}" root must be a JSON object.`,
    })
    return violations
  }

  if (
    parsed['schemaVersion'] !== undefined &&
    (typeof parsed['schemaVersion'] !== 'number' ||
      !Number.isInteger(parsed['schemaVersion']) ||
      parsed['schemaVersion'] < 1)
  ) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Baseline "${relPath}" schemaVersion must be a positive integer.`,
    })
  }

  if (
    parsed['unit'] !== undefined &&
    (typeof parsed['unit'] !== 'string' || parsed['unit'].trim().length === 0)
  ) {
    violations.push({
      file: relPath,
      rule: 'invalid-perf-baseline',
      message: `Baseline "${relPath}" unit must be a non-empty string.`,
    })
  }

  if (parsed['maxRegressionPct'] !== undefined) {
    const threshold = parsed['maxRegressionPct']
    if (
      typeof threshold !== 'number' ||
      !Number.isFinite(threshold) ||
      threshold < 0
    ) {
      violations.push({
        file: relPath,
        rule: 'invalid-perf-baseline',
        message: `Baseline "${relPath}" maxRegressionPct must be a finite non-negative number.`,
      })
    } else if (threshold > maxAllowedPct) {
      violations.push({
        file: relPath,
        rule: 'excessive-regression-threshold',
        message: `Baseline "${relPath}" sets maxRegressionPct=${threshold}, exceeding the <= ${maxAllowedPct}% critical-analysis ceiling. Keep <= ${maxAllowedPct}% and salvage, justify, or revert regressions instead of raising the limit.`,
      })
    }
  }

  validateMetricsMap(relPath, parsed['metrics'], violations)
  return violations
}

export function checkPerfBaselines(
  rootDir = REPO_ROOT,
  options: {
    files?: readonly string[]
    maxAllowedPct?: number
  } = {},
): PerfBaselinesSummary {
  const maxAllowedPct = options.maxAllowedPct ?? MAX_ALLOWED_REGRESSION_PCT
  const discovered = options.files
    ? [...options.files].map(toPosix)
    : listBaselineCandidates(rootDir)

  const violations: PerfBaselineViolation[] = []
  let checkedBaselines = 0

  for (const relPath of discovered.toSorted()) {
    if (relPath !== DEFAULT_PERF_BASELINES_PATH) {
      violations.push({
        file: relPath,
        rule: 'misplaced-perf-baseline',
        message: `Performance baseline "${relPath}" must live at "${DEFAULT_PERF_BASELINES_PATH}".`,
      })
    }
    const absPath = path.resolve(rootDir, relPath)
    if (!existsSync(absPath)) {
      continue
    }
    checkedBaselines += 1
    violations.push(
      ...validatePerfBaselineContent(
        relPath,
        readFileSync(absPath, 'utf8'),
        maxAllowedPct,
      ),
    )
  }

  return {
    ok: violations.length === 0,
    checkedBaselines,
    violations,
  }
}

export function runCheckPerfBaselinesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPerfBaselines(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Performance baselines check passed (${summary.checkedBaselines} baseline file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate data/perf-baselines.json placement, schema, and <= 3% regression threshold ceiling',
  help: 'Usage: node check-perf-baselines.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPerfBaselinesCli, meta)
}
