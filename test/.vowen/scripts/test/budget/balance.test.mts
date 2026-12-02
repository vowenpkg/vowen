import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import { getDefaultLogger } from '../../../../../.vowen/scripts/logger/default.mts'
import {
  formatBalanceSummary,
  main,
  runBalance,
} from '../../../../../.vowen/scripts/test/budget/balance.mts'

const CLI_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/test/budget/balance.mts',
)

function writeReport(dir: string): string {
  const reportPath = path.join(dir, 'vitest.json')
  writeFileSync(
    reportPath,
    JSON.stringify({
      success: true,
      numTotalTests: 3,
      numPassedTests: 3,
      testResults: [
        {
          name: 'test/a.test.ts',
          status: 'passed',
          startTime: 100,
          endTime: 250,
          assertionResults: [{ status: 'passed' }],
        },
        {
          name: 'test/b.test.ts',
          status: 'passed',
          startTime: 200,
          endTime: 650,
          assertionResults: [{ status: 'passed' }, { status: 'passed' }],
        },
      ],
    }),
  )
  return reportPath
}

test('formatBalanceSummary renders readable diagnostic summary', () => {
  const output = formatBalanceSummary({
    status: 'over-budget',
    elapsedMs: 12_340,
    budgetMs: 10_000,
    fileCount: 2,
    testCount: 3,
    slowestFiles: [
      { name: 'test/b.test.ts', durationMs: 450 },
      { name: 'test/a.test.ts', durationMs: 150 },
    ],
    shards: [
      { index: 1, files: [{}], fileTimeMs: 450 },
      { index: 2, files: [{}], fileTimeMs: 150 },
    ],
    checks: [{ id: 'verify', action: 'Run shuffled checks.' }],
  })

  assert.match(
    output,
    /Test budget: over-budget\. 12\.34s elapsed \/ 10\.00s budget\./,
  )
  assert.match(output, /3 tests across 2 files\. Diagnostic only\./)
  assert.match(output, /450\.0ms test\/b\.test\.ts/)
  assert.match(output, /1\/2: 1 files, 450\.0ms weight/)
  assert.match(output, /verify: Run shuffled checks\./)
})

test('runBalance logs human summary when within budget and JSON when over budget', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-balance-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reportPath = writeReport(dir)

  const logs: string[] = []
  mock.method(getDefaultLogger(), 'log', (message: unknown) => {
    logs.push(String(message))
    return getDefaultLogger()
  })
  t.after(() => mock.restoreAll())

  const withinExit = runBalance([
    '-r',
    reportPath,
    '--budget',
    '10s',
    '--elapsed',
    '5s',
  ])
  assert.equal(withinExit, 0)
  assert.equal(logs.length, 1)
  assert.match(logs[0]!, /Test budget: within-budget-sample/)

  const overExit = runBalance([
    '-r',
    reportPath,
    '--budget',
    '10s',
    '--elapsed',
    '12.5s',
    '--shards',
    '2',
    '--top',
    '1',
    '--json',
  ])
  assert.equal(overExit, 1)
  assert.equal(logs.length, 2)
  const parsed = JSON.parse(logs[1]!) as {
    status: string
    overrunMs: number
    fileCount: number
    testCount: number
    slowestFiles: Array<{ name: string }>
    shards: unknown[]
  }
  assert.equal(parsed.status, 'over-budget')
  assert.equal(parsed.overrunMs, 2500)
  assert.equal(parsed.fileCount, 2)
  assert.equal(parsed.testCount, 3)
  assert.deepEqual(
    parsed.slowestFiles.map(f => f.name),
    ['test/b.test.ts'],
  )
  assert.equal(parsed.shards.length, 2)
})

test('main reads process.argv and returns exit code 2 on invalid arguments', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-balance-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reportPath = writeReport(dir)

  const logs: string[] = []
  const errors: string[] = []
  mock.method(getDefaultLogger(), 'log', (message: unknown) => {
    logs.push(String(message))
    return getDefaultLogger()
  })
  mock.method(getDefaultLogger(), 'error', (message: unknown) => {
    errors.push(String(message))
    return getDefaultLogger()
  })
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
    mock.restoreAll()
  })

  process.argv = [
    process.execPath,
    CLI_PATH,
    '-r',
    reportPath,
    '--budget',
    '10s',
    '--elapsed',
    '4s',
  ]
  assert.equal(main(), 0)
  assert.equal(logs.length, 1)

  process.argv = [process.execPath, CLI_PATH]
  assert.equal(main(), 2)
  assert.equal(errors.length, 1)
  assert.match(
    errors[0]!,
    /test budget balance: .* Run with --help for examples\./,
  )
})

test('balance.mts CLI handles --describe, --help, and report execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-balance-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reportPath = writeReport(dir)

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'balance.mts')

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /ranks completed test costs/)

  const execRun = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      '-r',
      reportPath,
      '--budget',
      '10s',
      '--elapsed',
      '3s',
      '--json',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(execRun.status, 0, execRun.stderr)
  const payload = JSON.parse(execRun.stdout) as { status: string }
  assert.equal(payload.status, 'within-budget-sample')
})
