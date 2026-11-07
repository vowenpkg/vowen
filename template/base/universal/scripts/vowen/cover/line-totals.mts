import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { writeCoverageAggregateReport } from './aggregate-report.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'

export interface LaneCoverageTotals {
  components: CoverageComponent[]
  covered: number
  pct: string
  total: number
}

export interface CoverageComponent {
  lane: 'javascript' | 'rust' | 'go' | 'cpp'
  unit: 'lines' | 'statements'
  covered: number
  total: number
}

function measurableTsLines(
  ts: { coveredLines: number; totalLines: number } | undefined,
) {
  return ts?.coveredLines === 0 && ts.totalLines === 0 ? undefined : ts
}

export function combineWithTsLines(
  ts: { coveredLines: number; totalLines: number } | undefined,
  native: LaneCoverageTotals | undefined,
): LaneCoverageTotals | undefined {
  const measuredTs = measurableTsLines(ts)
  if (!measuredTs && !native) {
    return undefined
  }
  if (measuredTs) {
    validateLineCounts(measuredTs.coveredLines, measuredTs.totalLines)
  }
  if (native) {
    validateCoverageComponents(native)
  }
  const covered = (measuredTs?.coveredLines ?? 0) + (native?.covered ?? 0)
  const total = (measuredTs?.totalLines ?? 0) + (native?.total ?? 0)
  validateLineCounts(covered, total)
  const components: CoverageComponent[] = native ? [...native.components] : []
  if (measuredTs) {
    components.unshift({
      lane: 'javascript',
      unit: 'lines',
      covered: measuredTs.coveredLines,
      total: measuredTs.totalLines,
    })
  }
  const combined = {
    components,
    covered,
    pct: formatCoveragePct(covered, total),
    total,
  }
  validateCoverageComponents(combined)
  return combined
}

export function validateLineCounts(covered: number, total: number): void {
  if (
    !Number.isSafeInteger(covered) ||
    !Number.isSafeInteger(total) ||
    covered < 0 ||
    total <= 0 ||
    covered > total
  ) {
    throw new Error(
      'Invalid cumulative executable coverage counts: require safe integers with 0 <= covered <= total and total > 0',
    )
  }
}

export function validateCoverageComponents(totals: LaneCoverageTotals): void {
  validateLineCounts(totals.covered, totals.total)
  const lanes = new Set<string>()
  let covered = 0
  let total = 0
  for (const component of totals.components) {
    validateLineCounts(component.covered, component.total)
    if (
      lanes.has(component.lane) ||
      component.unit !== (component.lane === 'go' ? 'statements' : 'lines')
    ) {
      throw new Error(
        'Invalid coverage component metadata: require unique language lanes and their native measurement units',
      )
    }
    lanes.add(component.lane)
    covered += component.covered
    total += component.total
  }
  if (covered !== totals.covered || total !== totals.total) {
    throw new Error(
      'Coverage component counts do not match the cumulative numerator and denominator',
    )
  }
}

export function formatCoveragePct(covered: number, total: number): string {
  return total > 0 ? ((covered / total) * 100).toFixed(2) : '0.00'
}

export function rewriteSummaryLines(
  summaryPath: string,
  combined: LaneCoverageTotals,
): void {
  validateCoverageComponents(combined)
  let parsed: unknown
  if (existsSync(summaryPath)) {
    parsed = JSON.parse(readFileSync(summaryPath, 'utf8'))
  }
  const summary: Record<string, unknown> = isPlainObject(parsed)
    ? { ...parsed }
    : {}
  const totalValue = summary['total']
  const total: Record<string, unknown> = isPlainObject(totalValue)
    ? { ...totalValue }
    : {}
  total['cumulativeCoverage'] = {
    ...combined,
    pct: Number(formatCoveragePct(combined.covered, combined.total)),
  }
  summary['total'] = total
  mkdirSync(path.dirname(summaryPath), { recursive: true })
  writeThroughMirrorLock(
    summaryPath,
    `${JSON.stringify(summary, undefined, 2)}\n`,
  )
  writeCoverageAggregateReport(
    path.dirname(summaryPath),
    {
      cumulativeCoverage: {
        components: combined.components,
        covered: combined.covered,
        total: combined.total,
        pct: formatCoveragePct(combined.covered, combined.total),
      },
    },
    { merge: true },
  )
}

export function cumulativeCoverageFailure(
  totals: LaneCoverageTotals | undefined,
  { threshold }: { threshold?: number | undefined } = {},
): string | undefined {
  if (threshold === undefined) {
    return undefined
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    return 'Invalid cumulative executable coverage threshold: expected a number from 0 through 100. Correct cover.cumulativeCoverageThreshold.'
  }
  if (!totals) {
    return 'Cumulative executable coverage is unavailable. Measure every enabled language before enforcing cover.cumulativeCoverageThreshold.'
  }
  validateCoverageComponents(totals)
  if ((totals.covered / totals.total) * 100 < threshold) {
    return `Cumulative executable coverage ${formatCoveragePct(totals.covered, totals.total)}% is below ${threshold}%. Cover the missing executable code before retrying.`
  }
  return undefined
}
