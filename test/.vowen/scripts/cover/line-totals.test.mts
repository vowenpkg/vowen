import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  combineWithTsLines,
  cumulativeCoverageFailure,
  formatCoveragePct,
  rewriteSummaryLines,
  validateCoverageComponents,
  validateLineCounts,
} from '../../../../.vowen/scripts/cover/line-totals.mts'
import type { LaneCoverageTotals } from '../../../../.vowen/scripts/cover/line-totals.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-line-totals-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('validateLineCounts accepts valid safe integer bounds and rejects invalid counts', () => {
  validateLineCounts(0, 1)
  validateLineCounts(5, 10)
  validateLineCounts(10, 10)

  const invalidCases: Array<[number, number]> = [
    [1.5, 2],
    [1, 2.5],
    [Number.NaN, 10],
    [1, Number.POSITIVE_INFINITY],
    [-1, 10],
    [0, 0],
    [0, -1],
    [11, 10],
  ]
  for (const [covered, total] of invalidCases) {
    assert.throws(
      () => validateLineCounts(covered, total),
      /Invalid cumulative executable coverage counts/,
    )
  }
})

test('validateCoverageComponents enforces unique lanes, native units, and matching sums', () => {
  const valid: LaneCoverageTotals = {
    components: [
      { lane: 'javascript', unit: 'lines', covered: 8, total: 10 },
      { lane: 'rust', unit: 'lines', covered: 4, total: 5 },
      { lane: 'go', unit: 'statements', covered: 3, total: 5 },
      { lane: 'cpp', unit: 'lines', covered: 5, total: 5 },
    ],
    covered: 20,
    pct: '80.00',
    total: 25,
  }
  validateCoverageComponents(valid)

  assert.throws(
    () =>
      validateCoverageComponents({
        components: [
          { lane: 'rust', unit: 'lines', covered: 2, total: 5 },
          { lane: 'rust', unit: 'lines', covered: 3, total: 5 },
        ],
        covered: 5,
        pct: '50.00',
        total: 10,
      }),
    /Invalid coverage component metadata/,
  )

  assert.throws(
    () =>
      validateCoverageComponents({
        components: [{ lane: 'go', unit: 'lines', covered: 3, total: 5 }],
        covered: 3,
        pct: '60.00',
        total: 5,
      }),
    /Invalid coverage component metadata/,
  )

  assert.throws(
    () =>
      validateCoverageComponents({
        components: [{ lane: 'cpp', unit: 'statements', covered: 3, total: 5 }],
        covered: 3,
        pct: '60.00',
        total: 5,
      }),
    /Invalid coverage component metadata/,
  )

  assert.throws(
    () =>
      validateCoverageComponents({
        components: [{ lane: 'rust', unit: 'lines', covered: 3, total: 5 }],
        covered: 4,
        pct: '80.00',
        total: 5,
      }),
    /Coverage component counts do not match/,
  )

  assert.throws(
    () =>
      validateCoverageComponents({
        components: [{ lane: 'rust', unit: 'lines', covered: 3, total: 5 }],
        covered: 3,
        pct: '50.00',
        total: 6,
      }),
    /Coverage component counts do not match/,
  )
})

test('formatCoveragePct formats ratios and returns 0.00 when total is zero or negative', () => {
  assert.equal(formatCoveragePct(3, 4), '75.00')
  assert.equal(formatCoveragePct(1, 3), '33.33')
  assert.equal(formatCoveragePct(0, 0), '0.00')
  assert.equal(formatCoveragePct(0, -5), '0.00')
})

test('combineWithTsLines merges TypeScript and native totals and drops empty TS', () => {
  assert.equal(combineWithTsLines(undefined, undefined), undefined)
  assert.equal(
    combineWithTsLines({ coveredLines: 0, totalLines: 0 }, undefined),
    undefined,
  )

  const nativeTotals: LaneCoverageTotals = {
    components: [{ lane: 'go', unit: 'statements', covered: 9, total: 10 }],
    covered: 9,
    pct: '90.00',
    total: 10,
  }

  assert.deepEqual(
    combineWithTsLines({ coveredLines: 0, totalLines: 0 }, nativeTotals),
    nativeTotals,
  )

  assert.deepEqual(
    combineWithTsLines({ coveredLines: 8, totalLines: 10 }, undefined),
    {
      components: [
        { lane: 'javascript', unit: 'lines', covered: 8, total: 10 },
      ],
      covered: 8,
      pct: '80.00',
      total: 10,
    },
  )

  assert.deepEqual(
    combineWithTsLines({ coveredLines: 8, totalLines: 10 }, nativeTotals),
    {
      components: [
        { lane: 'javascript', unit: 'lines', covered: 8, total: 10 },
        { lane: 'go', unit: 'statements', covered: 9, total: 10 },
      ],
      covered: 17,
      pct: '85.00',
      total: 20,
    },
  )

  assert.throws(
    () => combineWithTsLines({ coveredLines: 2, totalLines: 1 }, undefined),
    /Invalid cumulative executable coverage counts/,
  )
})

test('rewriteSummaryLines creates and preserves summary and aggregate artifacts', t => {
  const dir = makeTempDir(t)
  const nestedDir = path.join(dir, 'nested', 'coverage')
  const summaryPath = path.join(nestedDir, 'coverage-summary.json')
  const aggregatePath = path.join(nestedDir, 'coverage-aggregate.json')

  const combined: LaneCoverageTotals = {
    components: [{ lane: 'javascript', unit: 'lines', covered: 19, total: 20 }],
    covered: 19,
    pct: '95.00',
    total: 20,
  }

  rewriteSummaryLines(summaryPath, combined)
  assert.deepEqual(JSON.parse(readFileSync(summaryPath, 'utf8')), {
    total: {
      cumulativeCoverage: {
        ...combined,
        pct: 95,
      },
    },
  })
  assert.deepEqual(JSON.parse(readFileSync(aggregatePath, 'utf8')), {
    cumulativeCoverage: combined,
  })

  // Existing summary with extra fields + existing aggregate report should merge cleanly.
  writeFileSync(
    summaryPath,
    JSON.stringify({
      'src/index.ts': { lines: { total: 20, covered: 19, pct: 95 } },
      total: { lines: { total: 20, covered: 19, pct: 95 } },
    }),
    'utf8',
  )
  writeFileSync(
    aggregatePath,
    JSON.stringify({
      types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
    }),
    'utf8',
  )
  rewriteSummaryLines(summaryPath, combined)

  assert.deepEqual(JSON.parse(readFileSync(summaryPath, 'utf8')), {
    'src/index.ts': { lines: { total: 20, covered: 19, pct: 95 } },
    total: {
      lines: { total: 20, covered: 19, pct: 95 },
      cumulativeCoverage: { ...combined, pct: 95 },
    },
  })
  assert.deepEqual(JSON.parse(readFileSync(aggregatePath, 'utf8')), {
    types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
    cumulativeCoverage: combined,
  })

  // Non-plain-object summary and non-plain-object total fall back to clean objects.
  const otherDir = path.join(dir, 'non-plain')
  mkdirSync(otherDir, { recursive: true })
  const otherSummary = path.join(otherDir, 'coverage-summary.json')
  writeFileSync(otherSummary, JSON.stringify(['not-an-object']), 'utf8')
  rewriteSummaryLines(otherSummary, combined)
  assert.deepEqual(JSON.parse(readFileSync(otherSummary, 'utf8')), {
    total: { cumulativeCoverage: { ...combined, pct: 95 } },
  })

  writeFileSync(
    otherSummary,
    JSON.stringify({ total: 'not-an-object' }),
    'utf8',
  )
  rewriteSummaryLines(otherSummary, combined)
  assert.deepEqual(JSON.parse(readFileSync(otherSummary, 'utf8')), {
    total: { cumulativeCoverage: { ...combined, pct: 95 } },
  })
})

test('cumulativeCoverageFailure validates threshold, availability, and coverage floor', () => {
  const totals: LaneCoverageTotals = {
    components: [{ lane: 'cpp', unit: 'lines', covered: 9, total: 10 }],
    covered: 9,
    pct: '90.00',
    total: 10,
  }

  assert.equal(cumulativeCoverageFailure(undefined), undefined)
  assert.equal(cumulativeCoverageFailure(totals, {}), undefined)

  for (const badThreshold of [
    Number.NaN,
    -1,
    100.1,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.match(
      cumulativeCoverageFailure(totals, { threshold: badThreshold }) ?? '',
      /Invalid cumulative executable coverage threshold/,
    )
  }

  assert.match(
    cumulativeCoverageFailure(undefined, { threshold: 90 }) ?? '',
    /Cumulative executable coverage is unavailable/,
  )

  assert.equal(cumulativeCoverageFailure(totals, { threshold: 90 }), undefined)
  assert.match(
    cumulativeCoverageFailure(totals, { threshold: 95 }) ?? '',
    /Cumulative executable coverage 90\.00% is below 95%/,
  )
})
