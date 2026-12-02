import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { recordTypeCoverageResult } from '../../../../../.vowen/scripts/cover/types/report.mts'
import type { AggregateCoverage } from '../../../../../.vowen/scripts/util/coverage-merge.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-type-report-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function captureStderr(t: test.TestContext): string[] {
  const chunks: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  })
  return chunks
}

test('recordTypeCoverageResult writes passed report and aggregate section for valid output', t => {
  const dir = makeTempDir(t)
  const reportDir = path.join(dir, 'nested', 'reports')
  const stderrChunks = captureStderr(t)

  const aggregate: AggregateCoverage = {
    branches: '90.00',
    functions: '95.00',
    lines: '98.00',
    statements: '97.00',
    coveredLines: 98,
    totalLines: 100,
    totalStatements: 100,
  }

  const outcome = recordTypeCoverageResult({
    result: {
      exitCode: 0,
      stdout: '(198 / 200) 99.00%\n',
      stderr: '',
    },
    reportDir,
    aggregate,
  })

  assert.deepEqual(outcome, { exitCode: 0, percent: 99 })
  assert.deepEqual(stderrChunks, [])

  const report = JSON.parse(
    readFileSync(path.join(reportDir, 'type-coverage.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(report, {
    status: 'passed',
    engine: 'typescript-7-native',
    strict: false,
    exitCode: 0,
    covered: 198,
    total: 200,
    percent: 99,
    output: '(198 / 200) 99.00%',
  })

  const aggReport = JSON.parse(
    readFileSync(path.join(reportDir, 'coverage-aggregate.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(aggReport, {
    execution: aggregate,
    types: {
      status: 'passed',
      engine: 'typescript-7-native',
      strict: false,
      exitCode: 0,
      covered: 198,
      total: 200,
      percent: 99,
    },
  })
})

test('recordTypeCoverageResult fails with exitCode 1 when output measurement is missing', t => {
  const dir = makeTempDir(t)
  const stderrChunks = captureStderr(t)

  const outcome = recordTypeCoverageResult({
    result: {
      exitCode: 0,
      stdout: 'no percentage here',
      stderr: 'extra details',
    },
    reportDir: dir,
  })

  assert.deepEqual(outcome, { exitCode: 1, percent: undefined })
  assert.equal(existsSync(path.join(dir, 'coverage-aggregate.json')), false)

  const report = JSON.parse(
    readFileSync(path.join(dir, 'type-coverage.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(report, {
    status: 'failed',
    engine: 'typescript-7-native',
    strict: false,
    exitCode: 1,
    output: 'no percentage here\nextra details',
  })

  const errOutput = stderrChunks.join('')
  assert.match(errOutput, /Saw: exit 0, missing or invalid measurement/)
})

test('recordTypeCoverageResult treats out-of-range measurements as invalid', t => {
  const dir = makeTempDir(t)
  const stderrChunks = captureStderr(t)

  const overCovered = recordTypeCoverageResult({
    result: {
      exitCode: 0,
      stdout: '(101 / 100) 99.5%',
      stderr: '',
    },
    reportDir: dir,
  })
  assert.deepEqual(overCovered, { exitCode: 1, percent: undefined })

  const overPercent = recordTypeCoverageResult({
    result: {
      exitCode: 0,
      stdout: '(50 / 100) 101%',
      stderr: '',
    },
    reportDir: dir,
  })
  assert.deepEqual(overPercent, { exitCode: 1, percent: undefined })

  assert.match(stderrChunks.join(''), /missing or invalid measurement/)
})

test('recordTypeCoverageResult preserves non-zero exitCode when measurement is valid', t => {
  const dir = makeTempDir(t)
  const stderrChunks = captureStderr(t)

  const outcome = recordTypeCoverageResult({
    result: {
      exitCode: 2,
      stdout: '(50 / 100) 50%',
      stderr: 'threshold failed',
    },
    reportDir: dir,
  })

  assert.deepEqual(outcome, { exitCode: 2, percent: 50 })
  const report = JSON.parse(
    readFileSync(path.join(dir, 'type-coverage.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(report, {
    status: 'failed',
    engine: 'typescript-7-native',
    strict: false,
    exitCode: 2,
    covered: 50,
    total: 100,
    percent: 50,
    output: '(50 / 100) 50%\nthreshold failed',
  })

  assert.match(stderrChunks.join(''), /Saw: exit 2, valid measurement/)
})
