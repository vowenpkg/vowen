import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  aggregateFromLcov,
  buildBunCoverageArgs,
  COVER_RUNNERS,
  coverRunnerLimitations,
  coverThresholdKeyErrors,
  DEFAULT_COVER_RUNNER,
  lcovToIstanbulSummary,
  parseLcov,
  perFileThresholdFailures,
  resolveCoverRunner,
} from '../../../../.vowen/scripts/cover/runner.mts'
import type { LcovFileCoverage } from '../../../../.vowen/scripts/cover/runner.mts'

const CONFIG_PATH = '.config/repo/vowen.json'

test('resolveCoverRunner resolves defaults, valid runners, and formats errors for invalid values', () => {
  assert.deepEqual(COVER_RUNNERS, ['bun', 'vitest'])
  assert.equal(DEFAULT_COVER_RUNNER, 'vitest')

  assert.deepEqual(resolveCoverRunner(undefined, CONFIG_PATH), {
    runner: 'vitest',
  })
  assert.deepEqual(resolveCoverRunner('vitest', CONFIG_PATH), {
    runner: 'vitest',
  })
  assert.deepEqual(resolveCoverRunner('bun', CONFIG_PATH), { runner: 'bun' })

  const unknownString = resolveCoverRunner('jest', CONFIG_PATH)
  assert.ok('error' in unknownString)
  assert.match(unknownString.error, /Unknown coverage runner "jest"/)
  assert.match(unknownString.error, /Where: \.config\/repo\/vowen\.json/)
  assert.match(unknownString.error, /bun, vitest/)

  const nonString = resolveCoverRunner(42, CONFIG_PATH)
  assert.ok('error' in nonString)
  assert.match(nonString.error, /Unknown coverage runner 42/)
})

test('coverThresholdKeyErrors validates thresholds, perFileThresholds, and groupThresholds', () => {
  assert.deepEqual(coverThresholdKeyErrors({}, CONFIG_PATH), [])

  assert.deepEqual(
    coverThresholdKeyErrors(
      {
        thresholds: {
          branches: 80,
          functions: 90,
          lines: 95,
          statements: 95,
        },
        perFileThresholds: {
          'src/a.ts': { lines: 85 },
        },
        groupThresholds: {
          'src/**/*.ts': { lines: 90 },
        },
      },
      CONFIG_PATH,
    ),
    [],
  )

  const errors = coverThresholdKeyErrors(
    {
      thresholds: {
        branch: 80,
        function: 90,
        line: 95,
        statement: 95,
        bogus: 50,
      } as Record<string, number>,
      perFileThresholds: {
        'src/a.ts': { line: 75, extra: 10 } as Record<string, number>,
      },
      groupThresholds: {
        'src/**/*.ts': { unknownMetric: 80 },
      } as Record<string, Record<string, number>>,
    },
    CONFIG_PATH,
  )

  assert.equal(errors.length, 8)
  assert.match(errors[0]!, /rename it to `branches`/)
  assert.match(errors[1]!, /rename it to `functions`/)
  assert.match(errors[2]!, /rename it to `lines`/)
  assert.match(errors[3]!, /rename it to `statements`/)
  assert.match(errors[4]!, /remove the key, or rename it/)
  assert.match(errors[5]!, /perFileThresholds\["src\/a\.ts"\]/)
  assert.match(errors[6]!, /Unknown coverage threshold key "extra"/)
  assert.match(errors[7]!, /groupThresholds/)
})

test('coverRunnerLimitations allows vitest and compatible bun configs, and rejects unsupported bun features', () => {
  const unsupportedConfig = {
    suites: { shared: {}, isolated: {} },
    thresholds: { branches: 80, lines: 90 },
    groupThresholds: { 'src/*.ts': { lines: 90 } },
  }

  assert.deepEqual(
    coverRunnerLimitations('vitest', unsupportedConfig, CONFIG_PATH),
    [],
  )
  assert.deepEqual(
    coverRunnerLimitations(
      'bun',
      {
        suites: { shared: {} },
        thresholds: { lines: 90, functions: 90, statements: 90 },
      },
      CONFIG_PATH,
    ),
    [],
  )
  assert.deepEqual(coverRunnerLimitations('bun', {}, CONFIG_PATH), [])

  const problems = coverRunnerLimitations('bun', unsupportedConfig, CONFIG_PATH)
  assert.equal(problems.length, 3)
  assert.match(problems[0]!, /multi-suite tier split/)
  assert.match(problems[0]!, /2 suites \(shared, isolated\)/)
  assert.match(problems[1]!, /branches threshold/)
  assert.match(problems[2]!, /grouped thresholds/)
})

test('buildBunCoverageArgs selects command prefix and forwards passthrough arguments', () => {
  assert.deepEqual(
    buildBunCoverageArgs({
      coverageDir: '/tmp/cov',
    }),
    [
      'exec',
      'bun',
      'test',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir=/tmp/cov',
    ],
  )

  assert.deepEqual(
    buildBunCoverageArgs({
      coverageDir: '/tmp/cov',
      packageTestScript: 'vitest run',
      passthroughArgs: ['--bail', 'test/a.test.ts'],
    }),
    [
      'exec',
      'bun',
      'test',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir=/tmp/cov',
      '--bail',
      'test/a.test.ts',
    ],
  )

  assert.deepEqual(
    buildBunCoverageArgs({
      coverageDir: '/tmp/cov',
      packageTestScript: 'node scripts/repo/test.mts',
      passthroughArgs: ['--timeout=1000'],
    }),
    [
      'run',
      'test',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir=/tmp/cov',
      '--timeout=1000',
    ],
  )
})

test('parseLcov parses summary tags, DA/FNDA fallbacks, implicit flushes, and path normalization', () => {
  const repoRoot = path.resolve('/tmp/fake-repo')
  const absFile = path.join(repoRoot, 'src', 'abs.ts')

  const lcov = [
    // Leading end_of_record and lines without colons should be ignored
    'end_of_record',
    'NO_COLON_LINE',
    '',
    // First record: uses explicit LF/LH/FNF/FNH summary tags + CRLF
    'TN:unit',
    'SF:src/first.ts',
    'FN:1,alpha',
    'FNDA:2,alpha',
    'FNDA:0,beta',
    'FNF:5',
    'FNH:4',
    'DA:1,1',
    'DA:2,0',
    'BRDA:1,0,0,1',
    'LF:10',
    'LH:8',
    'end_of_record',
    // Second record: absolute SF path, no LF/LH/FNF/FNH -> falls back to DA/FNDA counts,
    // flushed implicitly by the next SF line
    `SF:${absFile}`,
    'FNDA:3,run',
    'FNDA:0,unused',
    'DA:1,1',
    'DA:2,0',
    'DA:3',
    // Third record: flushed at EOF without trailing end_of_record
    'SF:./src/eof.ts',
    'LF:0',
    'LH:0',
    'FNF:0',
    'FNH:0',
  ].join('\r\n')

  const parsed = parseLcov(lcov, repoRoot)
  assert.deepEqual(parsed, [
    {
      file: 'src/first.ts',
      functionsHit: 4,
      functionsTotal: 5,
      linesHit: 8,
      linesTotal: 10,
    },
    {
      file: 'src/abs.ts',
      functionsHit: 1,
      functionsTotal: 2,
      linesHit: 1,
      linesTotal: 3,
    },
    {
      file: 'src/eof.ts',
      functionsHit: 0,
      functionsTotal: 0,
      linesHit: 0,
      linesTotal: 0,
    },
  ])
})

test('aggregateFromLcov and lcovToIstanbulSummary roll up empty and multi-file coverage', () => {
  assert.deepEqual(aggregateFromLcov([]), {
    branches: '0.00',
    coveredLines: 0,
    functions: '0.00',
    lines: '0.00',
    statements: '0.00',
    totalLines: 0,
    totalStatements: 0,
  })

  assert.deepEqual(lcovToIstanbulSummary([]), {
    total: {
      branches: { covered: 0, pct: 0, skipped: 0, total: 0 },
      functions: { covered: 0, pct: 0, skipped: 0, total: 0 },
      lines: { covered: 0, pct: 0, skipped: 0, total: 0 },
      statements: { covered: 0, pct: 0, skipped: 0, total: 0 },
    },
  })

  const files: LcovFileCoverage[] = [
    {
      file: 'src/a.ts',
      functionsHit: 3,
      functionsTotal: 4,
      linesHit: 9,
      linesTotal: 10,
    },
    {
      file: 'src/empty.ts',
      functionsHit: 0,
      functionsTotal: 0,
      linesHit: 0,
      linesTotal: 0,
    },
  ]

  assert.deepEqual(aggregateFromLcov(files), {
    branches: '0.00',
    coveredLines: 9,
    functions: '75.00',
    lines: '90.00',
    statements: '90.00',
    totalLines: 10,
    totalStatements: 10,
  })

  assert.deepEqual(lcovToIstanbulSummary(files), {
    'src/a.ts': {
      branches: { covered: 0, pct: 0, skipped: 0, total: 0 },
      functions: { covered: 3, pct: 75, skipped: 0, total: 4 },
      lines: { covered: 9, pct: 90, skipped: 0, total: 10 },
      statements: { covered: 9, pct: 90, skipped: 0, total: 10 },
    },
    'src/empty.ts': {
      branches: { covered: 0, pct: 0, skipped: 0, total: 0 },
      functions: { covered: 0, pct: 0, skipped: 0, total: 0 },
      lines: { covered: 0, pct: 0, skipped: 0, total: 0 },
      statements: { covered: 0, pct: 0, skipped: 0, total: 0 },
    },
    total: {
      branches: { covered: 0, pct: 0, skipped: 0, total: 0 },
      functions: { covered: 3, pct: 75, skipped: 0, total: 4 },
      lines: { covered: 9, pct: 90, skipped: 0, total: 10 },
      statements: { covered: 9, pct: 90, skipped: 0, total: 10 },
    },
  })
})

test('perFileThresholdFailures checks missing files, zero-total files, and metric breaches', () => {
  const files: LcovFileCoverage[] = [
    {
      file: 'src/a.ts',
      functionsHit: 1,
      functionsTotal: 2,
      linesHit: 7,
      linesTotal: 10,
    },
    {
      file: 'src/zero.ts',
      functionsHit: 0,
      functionsTotal: 0,
      linesHit: 0,
      linesTotal: 0,
    },
  ]

  assert.deepEqual(perFileThresholdFailures(files, undefined), [])

  assert.deepEqual(
    perFileThresholdFailures(files, {
      'src/zero.ts': { functions: 100, lines: 100, statements: 100 },
      'src/a.ts': { lines: 70 },
    }),
    [],
  )

  const failures = perFileThresholdFailures(files, {
    'src/missing.ts': { lines: 50 },
    'src\\a.ts': { statements: 80, functions: 75, lines: 80 },
  })

  assert.deepEqual(failures, [
    'src/missing.ts: no coverage record — the per-file floor is configured for a file the run never measured',
    'src/a.ts statements 70.00% < 80%',
    'src/a.ts functions 50.00% < 75%',
    'src/a.ts lines 70.00% < 80%',
  ])
})
