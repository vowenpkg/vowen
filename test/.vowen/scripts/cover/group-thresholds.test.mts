import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  groupThresholdConfigErrors,
  groupThresholdFailures,
  measureCoverageGroups,
} from '../../../../.vowen/scripts/cover/group-thresholds.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

function makeCoverageFile(opts: {
  branchesCovered?: number
  branchesTotal?: number
  functionsCovered?: number
  functionsTotal?: number
  linesCovered: number
  linesTotal: number
}): CoverageFileFinal {
  const s: Record<string, number> = {}
  const statementMap: Record<
    string,
    {
      start: { line: number; column: number }
      end: { line: number; column: number }
    }
  > = {}
  for (let i = 0; i < opts.linesTotal; i += 1) {
    const id = String(i)
    s[id] = i < opts.linesCovered ? 1 : 0
    statementMap[id] = {
      start: { line: i + 1, column: 0 },
      end: { line: i + 1, column: 10 },
    }
  }
  const f: Record<string, number> = {}
  const fnTotal = opts.functionsTotal ?? 0
  const fnCovered = opts.functionsCovered ?? 0
  for (let i = 0; i < fnTotal; i += 1) {
    f[String(i)] = i < fnCovered ? 1 : 0
  }
  const b: Record<string, number[]> = {}
  const brTotal = opts.branchesTotal ?? 0
  const brCovered = opts.branchesCovered ?? 0
  if (brTotal > 0) {
    const arms: number[] = []
    for (let i = 0; i < brTotal; i += 1) {
      arms.push(i < brCovered ? 1 : 0)
    }
    b['0'] = arms
  }
  return { b, f, s, statementMap }
}

describe('cover/group-thresholds', () => {
  describe('groupThresholdConfigErrors', () => {
    it('returns no errors when groups is undefined or valid', () => {
      assert.deepEqual(
        groupThresholdConfigErrors(undefined, 'cover.groupThresholds'),
        [],
      )
      assert.deepEqual(
        groupThresholdConfigErrors(
          {
            'src/**/*.ts': {
              branches: 0,
              functions: 50,
              lines: 85.5,
              statements: 100,
            },
          },
          'cover.groupThresholds',
        ),
        [],
      )
    })

    it('rejects non-object, null, array, and empty groups', () => {
      for (const bad of [null, [], 'src/**', 42]) {
        const errs = groupThresholdConfigErrors(bad, 'cover.groupThresholds')
        assert.equal(errs.length, 1)
        assert.match(errs[0]!, /Invalid coverage groups/)
        assert.match(errs[0]!, /cover\.groupThresholds/)
      }

      const emptyErrs = groupThresholdConfigErrors({}, 'cover.groupThresholds')
      assert.equal(emptyErrs.length, 1)
      assert.match(emptyErrs[0]!, /Saw: an empty object/)
    })

    it('validates group patterns, threshold blocks, metric keys, and percentage bounds', () => {
      const errs = groupThresholdConfigErrors(
        {
          '   ': null,
          'src/*.ts': [],
          'lib/*.ts': {},
          'app/*.ts': {
            unknownMetric: 80,
            branches: '80',
            functions: Number.NaN,
            lines: -1,
            statements: 100.5,
          },
        },
        'cover.groupThresholds',
      )

      assert.equal(errs.length, 9)
      assert.match(errs[0]!, /Invalid coverage group pattern/)
      assert.match(errs[1]!, /Invalid coverage group thresholds/)
      assert.match(errs[2]!, /Invalid coverage group thresholds/)
      assert.match(errs[3]!, /Saw: no metrics/)
      assert.match(errs[4]!, /Unknown coverage threshold key "unknownMetric"/)
      assert.match(errs[5]!, /branches\. Saw: "80"/)
      assert.match(errs[6]!, /functions\. Saw: null/)
      assert.match(errs[7]!, /lines\. Saw: -1/)
      assert.match(errs[8]!, /statements\. Saw: 100\.5/)
    })
  })

  describe('measureCoverageGroups', () => {
    it('normalizes posix, windows, and relative paths and aggregates metric tallies', () => {
      const report: Record<string, CoverageFileFinal> = {
        '/repo/src/b.ts': makeCoverageFile({
          branchesCovered: 1,
          branchesTotal: 2,
          functionsCovered: 1,
          functionsTotal: 2,
          linesCovered: 3,
          linesTotal: 4,
        }),
        'src/a.ts': makeCoverageFile({
          branchesCovered: 1,
          branchesTotal: 2,
          functionsCovered: 2,
          functionsTotal: 2,
          linesCovered: 1,
          linesTotal: 4,
        }),
        'lib/empty.ts': {},
      }

      const results = measureCoverageGroups('/repo', report, {
        'src/**/*.ts': { lines: 50 },
        'lib/*.ts': { lines: 0 },
      })

      assert.equal(results.length, 2)
      // Sorted by pattern: lib/*.ts before src/**/*.ts
      assert.equal(results[0]!.pattern, 'lib/*.ts')
      assert.deepEqual(results[0]!.files, ['lib/empty.ts'])
      assert.deepEqual(results[0]!.actual, {
        branches: 0,
        functions: 0,
        lines: 0,
        statements: 0,
      })

      assert.equal(results[1]!.pattern, 'src/**/*.ts')
      assert.deepEqual(results[1]!.files, ['src/a.ts', 'src/b.ts'])
      assert.deepEqual(results[1]!.totals, {
        branches: { covered: 2, total: 4 },
        functions: { covered: 3, total: 4 },
        lines: { covered: 4, total: 8 },
        statements: { covered: 4, total: 8 },
      })
      assert.deepEqual(results[1]!.actual, {
        branches: 50,
        functions: 75,
        lines: 50,
        statements: 50,
      })
    })

    it('handles windows absolute paths cleanly', () => {
      const winReport: Record<string, CoverageFileFinal> = {
        'C:\\repo\\src\\win.ts': makeCoverageFile({
          linesCovered: 2,
          linesTotal: 2,
        }),
      }
      const results = measureCoverageGroups('C:\\repo', winReport, {
        'src/*.ts': { lines: 100 },
      })
      assert.equal(results.length, 1)
      assert.deepEqual(results[0]!.files, ['src/win.ts'])
      assert.equal(results[0]!.actual.lines, 100)
    })
  })

  describe('groupThresholdFailures', () => {
    it('handles undefined groups and unavailable report', () => {
      assert.deepEqual(groupThresholdFailures('/repo', {}, undefined), [])
      assert.deepEqual(
        groupThresholdFailures('/repo', undefined, {
          'src/*.ts': { lines: 80 },
        }),
        ['group coverage unavailable — cannot verify grouped thresholds'],
      )
    })

    it('reports unmatched groups and metric shortfalls while passing satisfied floors', () => {
      const report: Record<string, CoverageFileFinal> = {
        '/repo/src/index.ts': makeCoverageFile({
          branchesCovered: 1,
          branchesTotal: 4,
          functionsCovered: 1,
          functionsTotal: 2,
          linesCovered: 3,
          linesTotal: 4,
        }),
      }

      const failures = groupThresholdFailures('/repo', report, {
        'docs/*.ts': { lines: 10 },
        'src/*.ts': {
          branches: 50,
          functions: 50,
          lines: 80,
        },
      })

      assert.deepEqual(failures, [
        'docs/*.ts: no coverage records matched the configured group',
        'src/*.ts branches 25.00% < 50%',
        'src/*.ts lines 75.00% < 80%',
      ])

      assert.deepEqual(
        groupThresholdFailures('/repo', report, {
          'src/*.ts': {
            branches: 25,
            functions: 50,
            lines: 75,
            statements: 75,
          },
        }),
        [],
      )
    })
  })
})
