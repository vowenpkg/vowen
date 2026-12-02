import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { formatCumulativeCoverage } from '../../../../.vowen/scripts/cover/cumulative-report.mts'
import type { LaneCoverageTotals } from '../../../../.vowen/scripts/cover/line-totals.mts'

describe('formatCumulativeCoverage', () => {
  it('returns an empty string when totals are undefined', () => {
    assert.equal(formatCumulativeCoverage(undefined), '')
    assert.equal(
      formatCumulativeCoverage(undefined, { partial: true, prefix: '  ' }),
      '',
    )
  })

  it('formats cumulative coverage with default options and single component', () => {
    const totals: LaneCoverageTotals = {
      components: [
        { lane: 'javascript', unit: 'lines', covered: 45, total: 50 },
      ],
      covered: 45,
      pct: '90.00',
      total: 50,
    }

    assert.equal(
      formatCumulativeCoverage(totals),
      'Cumulative executable coverage: 90.00% (45/50) [javascript 45/50 lines]',
    )
  })

  it('formats partial coverage with a prefix and multiple language components', () => {
    const totals: LaneCoverageTotals = {
      components: [
        { lane: 'javascript', unit: 'lines', covered: 80, total: 100 },
        { lane: 'rust', unit: 'lines', covered: 20, total: 25 },
        { lane: 'go', unit: 'statements', covered: 15, total: 20 },
        { lane: 'cpp', unit: 'lines', covered: 5, total: 5 },
      ],
      covered: 120,
      pct: '80.00',
      total: 150,
    }

    assert.equal(
      formatCumulativeCoverage(totals, { partial: true, prefix: '  -> ' }),
      '  -> Partial executable coverage: 80.00% (120/150) [javascript 80/100 lines; rust 20/25 lines; go 15/20 statements; cpp 5/5 lines]',
    )
  })

  it('throws when totals fail component validation', () => {
    const invalid: LaneCoverageTotals = {
      components: [],
      covered: 10,
      pct: '50.00',
      total: 20,
    }

    assert.throws(
      () => formatCumulativeCoverage(invalid),
      /Coverage component counts do not match/,
    )
  })
})
