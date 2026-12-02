import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { writeCoverageAggregateReport } from '../../../../.vowen/scripts/cover/aggregate-report.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-agg-report-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('writeCoverageAggregateReport creates nested directory and writes JSON report', t => {
  const dir = makeTempDir(t)
  const reportDir = path.join(dir, 'nested', 'reports')

  writeCoverageAggregateReport(reportDir, {
    types: {
      status: 'pass',
      engine: 'tsc',
      strict: true,
      exitCode: 0,
      covered: 99,
      total: 100,
      percent: 99,
    },
  })

  const reportPath = path.join(reportDir, 'coverage-aggregate.json')
  assert.equal(existsSync(reportPath), true)
  const parsed = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.deepEqual(parsed, {
    types: {
      status: 'pass',
      engine: 'tsc',
      strict: true,
      exitCode: 0,
      covered: 99,
      total: 100,
      percent: 99,
    },
  })
})

test('writeCoverageAggregateReport overwrites existing file when merge is false', t => {
  const dir = makeTempDir(t)
  const reportPath = path.join(dir, 'coverage-aggregate.json')
  writeFileSync(
    reportPath,
    JSON.stringify({
      cumulativeCoverage: { covered: 10, total: 20, percent: 50 },
    }),
    'utf8',
  )

  writeCoverageAggregateReport(dir, {
    types: { status: 'pass', engine: 'tsgo', strict: false, exitCode: 0 },
  })

  const parsed = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal('cumulativeCoverage' in parsed, false)
  assert.deepEqual(parsed['types'], {
    status: 'pass',
    engine: 'tsgo',
    strict: false,
    exitCode: 0,
  })
})

test('writeCoverageAggregateReport merges with existing plain-object artifact when merge is true', t => {
  const dir = makeTempDir(t)
  const reportPath = path.join(dir, 'coverage-aggregate.json')
  writeFileSync(
    reportPath,
    JSON.stringify({
      cumulativeCoverage: { covered: 80, total: 100, percent: 80 },
      types: { status: 'old', engine: 'tsc', strict: true, exitCode: 1 },
    }),
    'utf8',
  )

  writeCoverageAggregateReport(
    dir,
    {
      types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
    },
    { merge: true },
  )

  const parsed = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.deepEqual(parsed, {
    cumulativeCoverage: { covered: 80, total: 100, percent: 80 },
    types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
  })
})

test('writeCoverageAggregateReport handles merge when prior report file does not exist', t => {
  const dir = makeTempDir(t)
  const reportDir = path.join(dir, 'fresh')

  writeCoverageAggregateReport(
    reportDir,
    {
      cumulativeCoverage: { covered: 50, total: 100, percent: 50 },
    },
    { merge: true },
  )

  const parsed = JSON.parse(
    readFileSync(path.join(reportDir, 'coverage-aggregate.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(parsed, {
    cumulativeCoverage: { covered: 50, total: 100, percent: 50 },
  })
})

test('writeCoverageAggregateReport throws when merge target is not a plain object', t => {
  const dir = makeTempDir(t)
  const reportPath = path.join(dir, 'coverage-aggregate.json')

  for (const malformed of ['[]', 'null', '"text"', '42']) {
    writeFileSync(reportPath, malformed, 'utf8')
    assert.throws(
      () =>
        writeCoverageAggregateReport(
          dir,
          {
            types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
          },
          { merge: true },
        ),
      {
        message:
          'Coverage aggregate artifact is malformed. Rerun complete coverage before publishing cumulative counts.',
      },
    )
  }
})

test('writeCoverageAggregateReport writes through read-only mirror lock and restores mode', t => {
  const dir = makeTempDir(t)
  mkdirSync(dir, { recursive: true })
  const reportPath = path.join(dir, 'coverage-aggregate.json')
  writeFileSync(reportPath, JSON.stringify({ existing: true }), 'utf8')
  chmodSync(reportPath, 0o444)
  t.after(() => {
    if (existsSync(reportPath)) {
      chmodSync(reportPath, 0o644)
    }
  })

  writeCoverageAggregateReport(
    dir,
    {
      types: { status: 'pass', engine: 'tsc', strict: true, exitCode: 0 },
    },
    { merge: true },
  )

  assert.equal(statSync(reportPath).mode & 0o777, 0o444)
  const parsed = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(parsed['existing'], true)
})
