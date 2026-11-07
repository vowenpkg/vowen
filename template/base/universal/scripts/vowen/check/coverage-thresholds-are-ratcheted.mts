#!/usr/bin/env node
/*
 * @file Assert the Cover thresholds track measured coverage — the ratchet is
 *   law, not a manual habit.
 *
 *   New features ship fully covered, so measured coverage climbs; a threshold
 *   left behind lets the NEXT uncovered feature burn that margin silently and
 *   the repo loses ground with a green gate. This check closes the loop: when
 *   any measured metric in the last cover run exceeds its committed threshold
 *   by more than the ratchet band, the threshold is stale and the check fails
 *   naming the gap. `--fix` writes the ratcheted values (one point under the
 *   measured floor). A threshold NEVER moves down — same one-way discipline as
 *   keel-pins-are-never-lowered; a genuine coverage regression fails the
 *   Cover gate itself, never this check.
 *
 *   Fail-open skips: no coverage summary on this tree (no cover run yet), or a
 *   repo with no cover thresholds configured (report-only coverage).
 *
 *   Exit: 0 ratcheted or not checkable; 1 at least one stale threshold.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'

import { COVERAGE_METRICS } from '../cover/discovery.mts'
import { measureCoverageGroups } from '../cover/group-thresholds.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { CoverageMetricName } from '../cover/discovery.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  COVERAGE_FINAL_PATH,
  COVERAGE_SUMMARY_PATH,
  findKeelConfig,
  REPO_ROOT,
} from '../paths.mts'
import type { CoverThresholds } from '../cover/discovery.mts'
import type { CoverageFileFinal } from '../util/coverage-merge.mts'

const logger = getScriptLogger()

// Headroom a measured metric may hold above its threshold before the ratchet
// is stale. Wide enough that run-to-run jitter (local-vs-CI drift runs well
// under half a point) never nags; narrow enough that a landed feature burst
// cannot hide. The `--fix` margin below stays inside this band, so a freshly
// ratcheted repo is always green here.
type RatchetMetric = CoverageMetricName | 'cumulativeCoverageThreshold'
const RATCHET_METRICS: readonly RatchetMetric[] = [
  ...COVERAGE_METRICS,
  'cumulativeCoverageThreshold',
]

export const RATCHET_BAND = 1.5

// What `--fix` leaves between the new threshold and the measured floor, the
// campaign convention: floor(measured) - 1 absorbs CI variance.
export const FIX_MARGIN = 1

// The bar the keel is climbing toward on every metric. The ratchet above keeps
// a threshold from moving DOWN; this names where it is going, so a metric
// parked well under the bar is visible in every run instead of living in
// somebody's head. Reported, never fatal: coverage is earned by writing tests,
// and failing the gate for a gap that only new tests can close would block
// every unrelated change until someone wrote them.
export const COVERAGE_FLOOR = 95

/**
 * Metrics whose committed threshold sits below the keel bar, lowest first, so
 * the report leads with the metric furthest from the bar.
 */
export interface BelowFloorOptions {
  readonly floor?: number | undefined
}

export function belowFloor(
  thresholds: Readonly<Record<string, number>>,
  options?: BelowFloorOptions | undefined,
): Array<{ metric: string; threshold: number; gap: number }> {
  const opts = { __proto__: null, ...options } as BelowFloorOptions
  const floor = opts.floor ?? COVERAGE_FLOOR
  const under: Array<{ metric: string; threshold: number; gap: number }> = []
  for (let i = 0, { length } = RATCHET_METRICS; i < length; i += 1) {
    const metric = RATCHET_METRICS[i]!
    const threshold = thresholds[metric]
    if (typeof threshold === 'number' && threshold < floor) {
      under.push({
        gap: Math.round((floor - threshold) * 10) / 10,
        metric,
        threshold,
      })
    }
  }
  return under.toSorted((a, b) => b.gap - a.gap)
}

export type StaleThreshold = {
  metric: RatchetMetric
  measured: number
  threshold: number
  ratcheted: number
}

export type StaleGroupThreshold = Omit<StaleThreshold, 'metric'> & {
  metric: CoverageMetricName
  pattern: string
}

export function readConfiguredGroupThresholds(
  configText: string,
): Record<string, CoverThresholds> | undefined {
  try {
    const parsed = JSON.parse(configText) as {
      cover?: { groupThresholds?: unknown | undefined } | undefined
    }
    const groups = parsed.cover?.groupThresholds
    return groups !== null && typeof groups === 'object'
      ? (groups as Record<string, CoverThresholds>)
      : undefined
  } catch {
    return undefined
  }
}

export function staleGroupThresholds(
  measured: ReturnType<typeof measureCoverageGroups>,
  thresholds: Readonly<Record<string, CoverThresholds>>,
): StaleGroupThreshold[] {
  const stale: StaleGroupThreshold[] = []
  for (const group of measured) {
    const configured = thresholds[group.pattern]!
    const configuredValues: Partial<Record<RatchetMetric, number>> = {}
    for (const metric of COVERAGE_METRICS) {
      const value = configured[metric]
      if (value !== undefined) {
        configuredValues[metric] = value
      }
    }
    for (const entry of staleThresholds(group.actual, configuredValues)) {
      if (entry.metric !== 'cumulativeCoverageThreshold') {
        stale.push({ ...entry, metric: entry.metric, pattern: group.pattern })
      }
    }
  }
  return stale
}

export function ratchetGroupConfigText(
  configText: string,
  stale: readonly StaleGroupThreshold[],
): string | undefined {
  let parsed: {
    cover?:
      | { groupThresholds?: Record<string, CoverThresholds> | undefined }
      | undefined
  }
  try {
    parsed = JSON.parse(configText) as typeof parsed
  } catch {
    return undefined
  }
  const groups = parsed.cover?.groupThresholds
  if (!groups) {
    return undefined
  }
  for (const entry of stale) {
    const group = groups[entry.pattern]
    if (!group || group[entry.metric] !== entry.threshold) {
      return undefined
    }
    group[entry.metric] = entry.ratcheted
  }
  return stringifyWithFormatting(parsed, getDefaultFormatting())
}

/**
 * The measured aggregate percentages from a cover run's summary JSON, or
 * `undefined` when the payload has no readable `total` block.
 */
export function readMeasuredTotals(
  summaryText: string,
): Partial<Record<RatchetMetric, number>> | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(summaryText)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const total = (parsed as Record<string, unknown>)['total']
  if (typeof total !== 'object' || total === null) {
    return undefined
  }
  const out: Partial<Record<RatchetMetric, number>> = {}
  for (let i = 0, { length } = RATCHET_METRICS; i < length; i += 1) {
    const metric = RATCHET_METRICS[i]!
    const totals = total as Record<string, unknown>
    const entry =
      metric === 'cumulativeCoverageThreshold'
        ? totals['cumulativeCoverage']
        : totals[metric]
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const pct = (entry as Record<string, unknown>)['pct']
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      out[metric] = pct
    }
  }
  return out
}

/**
 * The committed `cover.thresholds` block from a keel.json
 * payload, or `undefined` when the repo configures none (report-only).
 */
export function readConfiguredThresholds(
  configText: string,
): Partial<Record<RatchetMetric, number>> | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(configText)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const cover = (parsed as Record<string, unknown>)['cover']
  if (typeof cover !== 'object' || cover === null) {
    return undefined
  }
  const thresholds = (cover as Record<string, unknown>)['thresholds']
  const thresholdRecord =
    typeof thresholds === 'object' && thresholds !== null
      ? (thresholds as Record<string, unknown>)
      : {}
  const out: Partial<Record<RatchetMetric, number>> = {}
  for (let i = 0, { length } = RATCHET_METRICS; i < length; i += 1) {
    const metric = RATCHET_METRICS[i]!
    const value =
      metric === 'cumulativeCoverageThreshold'
        ? (cover as Record<string, unknown>)[metric]
        : thresholdRecord[metric]
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[metric] = value
    }
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Every metric whose measured value has outrun its committed threshold by
 * more than the ratchet band, with the value `--fix` would write. A ratchet
 * never lowers: a measured value below the threshold is the Cover gate's
 * problem and reports nothing here.
 */
export function staleThresholds(
  measured: Partial<Record<RatchetMetric, number>>,
  thresholds: Partial<Record<RatchetMetric, number>>,
): StaleThreshold[] {
  const out: StaleThreshold[] = []
  for (let i = 0, { length } = RATCHET_METRICS; i < length; i += 1) {
    const metric = RATCHET_METRICS[i]!
    const pct = measured[metric]
    const threshold = thresholds[metric]
    if (pct === undefined || threshold === undefined) {
      continue
    }
    const ratcheted = Math.max(threshold, Math.floor(pct) - FIX_MARGIN)
    if (pct - threshold > RATCHET_BAND && ratcheted > threshold) {
      out.push({ metric, measured: pct, ratcheted, threshold })
    }
  }
  return out
}

/**
 * Rewrite each stale `"<metric>": <n>` inside the config's `thresholds` block
 * with its ratcheted value, preserving every other byte of the file. Returns
 * the updated text, or `undefined` when a metric line cannot be located (the
 * caller fails loud rather than writing a partial ratchet).
 */
export function ratchetConfigText(
  configText: string,
  stale: readonly StaleThreshold[],
): string | undefined {
  let next = configText
  for (let i = 0, { length } = stale; i < length; i += 1) {
    const entry = stale[i]!
    const re = new RegExp(`("${entry.metric}"\\s*:\\s*)${entry.threshold}\\b`)
    if (!re.test(next)) {
      return undefined
    }
    next = next.replace(
      re,
      (_match: string, key: string) => `${key}${entry.ratcheted}`,
    )
  }
  return next
}

function measuredGroupRatchets(
  groups: Record<string, CoverThresholds> | undefined,
): StaleGroupThreshold[] {
  if (!groups || !existsSync(COVERAGE_FINAL_PATH)) {
    return []
  }
  const report = JSON.parse(
    readFileSync(COVERAGE_FINAL_PATH, 'utf8'),
  ) as Record<string, CoverageFileFinal>
  return staleGroupThresholds(
    measureCoverageGroups(REPO_ROOT, report, groups),
    groups,
  )
}

function reportBelowFloor(
  thresholds: Partial<Record<RatchetMetric, number>> | undefined,
): void {
  const under = belowFloor(thresholds ?? {})
  if (under.length > 0) {
    logger.info(
      `[coverage-thresholds-are-ratcheted] ${under.length} metric(s) under the ${COVERAGE_FLOOR}% bar: ${under
        .map(m => `${m.metric} ${m.threshold} (-${m.gap})`)
        .join(', ')}`,
    )
  }
}

function writeRatchets(config: {
  configText: string
  location: string
  stale: StaleThreshold[]
  staleGroups: StaleGroupThreshold[]
}): boolean {
  const { configText, location, stale, staleGroups } = config
  const aggregateNext = stale.length
    ? ratchetConfigText(configText, stale)
    : configText
  const next =
    aggregateNext === undefined
      ? undefined
      : staleGroups.length
        ? ratchetGroupConfigText(aggregateNext, staleGroups)
        : aggregateNext
  if (next === undefined) {
    logger.fail(
      '[coverage-thresholds-are-ratcheted] could not locate a threshold line to rewrite.\n' +
        `  Where: ${location} cover.thresholds.\n` +
        '  Saw:   a stale metric whose literal value is not in the file.\n' +
        '  Fix:   ratchet the block by hand to the values reported above.',
    )
    return false
  }
  writeFileSync(location, next)
  for (const entry of [...stale, ...staleGroups]) {
    const subject =
      'pattern' in entry ? `${entry.pattern} ${entry.metric}` : entry.metric
    debugNs(
      'keel:check',
      `[coverage-thresholds-are-ratcheted] ${subject}: ${entry.threshold} -> ${entry.ratcheted} (measured ${entry.measured.toFixed(2)}).`,
    )
  }
  return true
}

function reportStaleRatchets(
  stale: readonly StaleThreshold[],
  staleGroups: readonly StaleGroupThreshold[],
): void {
  for (const entry of [...stale, ...staleGroups]) {
    const subject =
      'pattern' in entry ? `${entry.pattern} ${entry.metric}` : entry.metric
    logger.fail(
      `[coverage-thresholds-are-ratcheted] ${subject} threshold is stale: measured ${entry.measured.toFixed(2)} vs committed ${entry.threshold} (band ${RATCHET_BAND}).`,
    )
  }
  logger.error(
    '  Covered features raised the measurement; lock the gains so the next\n' +
      '  uncovered change cannot burn the margin silently. Fix: run\n' +
      '  `node scripts/vowen/check/coverage-thresholds-are-ratcheted.mts --fix`\n' +
      '  and commit the ratcheted thresholds.',
  )
}

export async function main(): Promise<void> {
  const fix = process.argv.includes('--fix')
  if (!existsSync(COVERAGE_SUMMARY_PATH)) {
    // No cover run on this tree — the ratchet has nothing to compare against.
    return
  }
  const measured = readMeasuredTotals(
    readFileSync(COVERAGE_SUMMARY_PATH, 'utf8'),
  )
  if (!measured) {
    return
  }
  const location = findKeelConfig()
  if (!location) {
    return
  }
  const configText = readFileSync(location.path, 'utf8')
  const thresholds = readConfiguredThresholds(configText)
  const groupThresholds = readConfiguredGroupThresholds(configText)
  if (!thresholds && !groupThresholds) {
    // Report-only repo — no gate to ratchet.
    return
  }
  // Where the thresholds stand against the bar. Printed on every run, clean or
  // not, so a metric parked under it stays visible rather than being noticed
  // only when somebody goes looking.
  reportBelowFloor(thresholds)

  const stale = staleThresholds(measured, thresholds ?? {})
  const staleGroups = measuredGroupRatchets(groupThresholds)
  if (!stale.length && !staleGroups.length) {
    debugNs(
      'keel:check',
      '[coverage-thresholds-are-ratcheted] every Cover threshold tracks the measured coverage.',
    )
    return
  }
  if (fix) {
    if (
      !writeRatchets({
        configText,
        location: location.path,
        stale,
        staleGroups,
      })
    ) {
      process.exitCode = 1
    }
    return
  }
  reportStaleRatchets(stale, staleGroups)
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the Cover thresholds are ratcheted up to the measured coverage — gains lock, ground is never lost',
  help: `Usage: node scripts/vowen/check/coverage-thresholds-are-ratcheted.mts [--fix]`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; only runs when node executes this file as the process entry, never under the in-process test runner */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
