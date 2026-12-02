import assert from 'node:assert/strict'
import test from 'node:test'

import { FormatRegistry } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

import {
  COVER_BUDGET_MS,
  TEST_BUDGET_MS,
} from '../../../../.vowen/scripts/constants/test-budget.mts'
import { COVER_RUNNERS } from '../../../../.vowen/scripts/cover/runner.mts'
import {
  CoverageSchema,
  CoverSchema,
  VitestSchema,
} from '../../../../.vowen/scripts/vowen-schema/testing.mts'

function ensureDateFormat(t: test.TestContext): void {
  const hadDate = FormatRegistry.Has('date')
  if (!hadDate) {
    FormatRegistry.Set('date', value => /^\d{4}-\d{2}-\d{2}$/.test(value))
    t.after(() => {
      FormatRegistry.Delete('date')
    })
  }
}

test('CoverSchema accepts empty, full, and per-runner configurations', t => {
  ensureDateFormat(t)

  assert.equal(Value.Check(CoverSchema, {}), true)
  for (const runner of COVER_RUNNERS) {
    assert.equal(Value.Check(CoverSchema, { runner }), true)
  }

  assert.equal(
    Value.Check(CoverSchema, {
      budgetAllowances: {
        fast: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: COVER_BUDGET_MS.ci,
          measuredMs: 1200,
          node: 'v26.12.0',
          platform: 'darwin-arm64',
          reason: 'Heavy fixture setup.',
          runId: 'run-1',
        },
        mid: {
          created: '2026-01-01',
          expires: '2026-02-01',
          maxMs: 5000,
          reason: 'Isolated spawn tests.',
        },
        slow: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: 1,
          reason: 'End-to-end suite.',
        },
      },
      cumulativeCoverageThreshold: 95.5,
      groupThresholds: {
        'src/core/**': {
          branches: 90,
          functions: 95,
          lines: 99,
          statements: 99,
        },
      },
      perFileThresholds: {
        'src/index.ts': {
          lines: 100,
        },
      },
      runner: 'vitest',
      suites: {
        unit: {
          config: '.config/vitest.unit.mts',
          runExclude: ['test/slow/**'],
        },
      },
      thresholds: {
        branches: 80,
        functions: 90,
        lines: 95,
        statements: 95,
      },
      typeThreshold: 100,
    }),
    true,
  )
})

test('CoverSchema rejects out-of-range thresholds, bad allowances, and extra fields', t => {
  ensureDateFormat(t)

  assert.equal(Value.Check(CoverSchema, { typeThreshold: -1 }), false)
  assert.equal(Value.Check(CoverSchema, { typeThreshold: 101 }), false)
  assert.equal(
    Value.Check(CoverSchema, { cumulativeCoverageThreshold: -0.1 }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, { cumulativeCoverageThreshold: 100.1 }),
    false,
  )
  assert.equal(Value.Check(CoverSchema, { runner: 'jest' }), false)
  assert.equal(
    Value.Check(CoverSchema, {
      groupThresholds: { 'src/**': { extra: 90 } },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      thresholds: { extra: 90 },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      suites: { unit: { unknown: true } },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      budgetAllowances: {
        fast: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: 0,
          reason: 'Zero is invalid.',
        },
      },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      budgetAllowances: {
        fast: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: COVER_BUDGET_MS.ci + 1,
          reason: 'Exceeds CI budget.',
        },
      },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      budgetAllowances: {
        fast: {
          created: 'not-a-date',
          expires: 'never',
          maxMs: 1000,
          reason: 'Invalid date.',
        },
      },
    }),
    false,
  )
  assert.equal(
    Value.Check(CoverSchema, {
      budgetAllowances: {
        fast: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: 1000,
          reason: '   ',
        },
      },
    }),
    false,
  )
  assert.equal(Value.Check(CoverSchema, { unknown: true }), false)
})

test('CoverageSchema validates include/exclude overlays', () => {
  assert.equal(Value.Check(CoverageSchema, {}), true)
  assert.equal(
    Value.Check(CoverageSchema, {
      exclude: {
        add: ['src/generated/**'],
        remove: ['scripts/**'],
      },
      include: ['scripts/**/*.mts'],
    }),
    true,
  )
  assert.equal(
    Value.Check(CoverageSchema, {
      exclude: { extra: [] },
    }),
    false,
  )
  assert.equal(Value.Check(CoverageSchema, { extra: true }), false)
})

test('VitestSchema validates lanes, bunTests, budget, and pool options', t => {
  ensureDateFormat(t)

  assert.equal(Value.Check(VitestSchema, {}), true)
  assert.equal(
    Value.Check(VitestSchema, {
      alias: { '@example/core': './packages/core/src/index.ts' },
      budgetAllowances: {
        fast: {
          created: '2026-01-01',
          expires: 'never',
          maxMs: 1000,
          reason: 'Allowed.',
        },
      },
      bunTests: ['test/bun/sample.test.mts', 'root.test.ts'],
      conditions: ['source'],
      conformanceExclude: ['test/conformance/**'],
      lanes: {
        fast: ['test/unit/**'],
        mid: ['test/mid/**'],
        slow: ['test/slow/**'],
      },
      legacyScriptTests: ['test/legacy.mjs'],
      maxWorkers: 2,
      nodeTestExclude: ['test/node/**'],
      nonIsolated: ['test/fast/**'],
      pool: 'forks',
      testBudgetMs: TEST_BUDGET_MS,
    }),
    true,
  )
  assert.equal(
    Value.Check(VitestSchema, { pool: 'threads', testBudgetMs: 1 }),
    true,
  )

  assert.equal(
    Value.Check(VitestSchema, {
      bunTests: ['test/a.fuzz.test.ts'],
    }),
    false,
  )
  assert.equal(
    Value.Check(VitestSchema, {
      bunTests: ['test/a.test.ts', 'test/a.test.ts'],
    }),
    false,
  )
  assert.equal(Value.Check(VitestSchema, { maxWorkers: 0 }), false)
  assert.equal(Value.Check(VitestSchema, { pool: 'vm' }), false)
  assert.equal(Value.Check(VitestSchema, { testBudgetMs: 0 }), false)
  assert.equal(
    Value.Check(VitestSchema, { testBudgetMs: TEST_BUDGET_MS + 1 }),
    false,
  )
  assert.equal(Value.Check(VitestSchema, { extra: true }), false)
})
