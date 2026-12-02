import {
  formatCoveragePct,
  validateCoverageComponents,
} from './line-totals.mts'
import type { LaneCoverageTotals } from './line-totals.mts'

export function formatCumulativeCoverage(
  totals: LaneCoverageTotals | undefined,
  {
    partial = false,
    prefix = '',
  }: { partial?: boolean | undefined; prefix?: string | undefined } = {},
): string {
  if (!totals) {
    return ''
  }
  validateCoverageComponents(totals)
  const components = totals.components
    .map(
      component =>
        `${component.lane} ${component.covered}/${component.total} ${component.unit}`,
    )
    .join('; ')
  return `${prefix}${partial ? 'Partial' : 'Cumulative'} executable coverage: ${formatCoveragePct(totals.covered, totals.total)}% (${totals.covered}/${totals.total})${components ? ` [${components}]` : ''}`
}
