import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { LaneTiming } from '../../../../.vowen/scripts/cover/lane-budget.mts'
import { captureCoverageSuiteReport } from '../../../../.vowen/scripts/cover/lane-report.mts'
import type { SuiteResult } from '../../../../.vowen/scripts/cover/run.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lane-report-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeTiming(): LaneTiming {
  return {
    lane: 'fast',
    budgetMs: 10_000,
    wallMs: 0,
    status: 'notApplicable',
    tests: { passed: 0, failed: 0, total: 0 },
    artifacts: [],
  }
}

function makeTarget(): SuiteResult {
  return { exitCode: 0, stdout: '', stderr: '' }
}

test('captureCoverageSuiteReport fails when test report is missing', t => {
  const dir = makeTempDir(t)
  const report = path.join(dir, 'missing-report.json')
  const timing = makeTiming()
  const target = makeTarget()
  const reports: Array<Record<string, CoverageFileFinal>> = []

  const files = captureCoverageSuiteReport({
    allowEmpty: false,
    report,
    final: path.join(dir, 'final.json'),
    scratchFinal: path.join(dir, 'scratch.json'),
    timing,
    target,
    reports,
  })

  assert.equal(files, 0)
  assert.equal(target.exitCode, 1)
  assert.match(target.stderr, /Missing test report:/)
  assert.deepEqual(timing.artifacts, [])
  assert.deepEqual(reports, [])
})

test('captureCoverageSuiteReport handles empty testResults according to allowEmpty', t => {
  const dir = makeTempDir(t)
  const report = path.join(dir, 'report.json')
  writeFileSync(
    report,
    JSON.stringify({
      numPassedTests: 0,
      numFailedTests: 0,
      numTotalTests: 0,
      testResults: [],
    }),
  )

  const strictTiming = makeTiming()
  const strictTarget = makeTarget()
  assert.equal(
    captureCoverageSuiteReport({
      allowEmpty: false,
      report,
      final: path.join(dir, 'final-strict.json'),
      scratchFinal: path.join(dir, 'scratch.json'),
      timing: strictTiming,
      target: strictTarget,
      reports: [],
    }),
    0,
  )
  assert.equal(strictTarget.exitCode, 1)
  assert.match(strictTarget.stderr, /Coverage report contains no test results:/)
  assert.deepEqual(strictTiming.artifacts, [report])

  const allowedTiming = makeTiming()
  const allowedTarget = makeTarget()
  assert.equal(
    captureCoverageSuiteReport({
      allowEmpty: true,
      report,
      final: path.join(dir, 'final-allowed.json'),
      scratchFinal: path.join(dir, 'scratch.json'),
      timing: allowedTiming,
      target: allowedTarget,
      reports: [],
    }),
    0,
  )
  assert.equal(allowedTarget.exitCode, 0)
  assert.equal(allowedTarget.stderr, '')
  assert.deepEqual(allowedTiming.artifacts, [report])
})

test('captureCoverageSuiteReport records failed tests and missing scratch coverage report', t => {
  const dir = makeTempDir(t)
  const report = path.join(dir, 'report.json')
  const scratchFinal = path.join(dir, 'missing-scratch.json')
  writeFileSync(
    report,
    JSON.stringify({
      numPassedTests: 1,
      numFailedTests: 2,
      numTotalTests: 3,
      testResults: [{ name: 'a.test.mts' }, { name: 'b.test.mts' }],
    }),
  )

  const timing = makeTiming()
  const target = makeTarget()
  const reports: Array<Record<string, CoverageFileFinal>> = []

  const files = captureCoverageSuiteReport({
    allowEmpty: false,
    report,
    final: path.join(dir, 'final.json'),
    scratchFinal,
    timing,
    target,
    reports,
  })

  assert.equal(files, 2)
  assert.deepEqual(timing.tests, { passed: 1, failed: 2, total: 3 })
  assert.equal(target.exitCode, 1)
  assert.match(target.stderr, /Missing coverage report:/)
  assert.deepEqual(timing.artifacts, [report])
  assert.deepEqual(reports, [])
})

test('captureCoverageSuiteReport flags empty coverage maps and persists non-empty coverage', t => {
  const dir = makeTempDir(t)
  const report = path.join(dir, 'report.json')
  const scratchEmpty = path.join(dir, 'scratch-empty.json')
  const finalEmpty = path.join(dir, 'final-empty.json')
  writeFileSync(
    report,
    JSON.stringify({
      numPassedTests: 2,
      numFailedTests: 0,
      numTotalTests: 2,
      testResults: [{ name: 'suite.test.mts' }],
    }),
  )
  writeFileSync(scratchEmpty, JSON.stringify({}))

  const emptyTiming = makeTiming()
  const emptyTarget = makeTarget()
  const emptyReports: Array<Record<string, CoverageFileFinal>> = []
  assert.equal(
    captureCoverageSuiteReport({
      allowEmpty: false,
      report,
      final: finalEmpty,
      scratchFinal: scratchEmpty,
      timing: emptyTiming,
      target: emptyTarget,
      reports: emptyReports,
    }),
    1,
  )
  assert.equal(emptyTarget.exitCode, 1)
  assert.match(emptyTarget.stderr, /Coverage report measured no source files:/)
  assert.equal(existsSync(finalEmpty), true)
  assert.deepEqual(emptyReports, [{}])
  assert.deepEqual(emptyTiming.artifacts, [report, finalEmpty])

  const scratchValid = path.join(dir, 'scratch-valid.json')
  const finalValid = path.join(dir, 'final-valid.json')
  const coveragePayload: Record<string, CoverageFileFinal> = {
    'src/index.mts': {
      s: { '0': 1 },
      b: {},
      f: { '0': 1 },
    },
  }
  writeFileSync(scratchValid, JSON.stringify(coveragePayload))

  const validTiming = makeTiming()
  const validTarget = makeTarget()
  const validReports: Array<Record<string, CoverageFileFinal>> = []
  assert.equal(
    captureCoverageSuiteReport({
      allowEmpty: false,
      report,
      final: finalValid,
      scratchFinal: scratchValid,
      timing: validTiming,
      target: validTarget,
      reports: validReports,
    }),
    1,
  )
  assert.equal(validTarget.exitCode, 0)
  assert.equal(validTarget.stderr, '')
  assert.deepEqual(validReports, [coveragePayload])
  assert.deepEqual(
    JSON.parse(readFileSync(finalValid, 'utf8')),
    coveragePayload,
  )
  assert.deepEqual(validTiming.artifacts, [report, finalValid])
})
