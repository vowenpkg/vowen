import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import CoverageMeasureReporter from '../../../../.vowen/scripts/cover/measure-reporter.mts'

function setEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('CoverageMeasureReporter no-ops when output path is unset', t => {
  setEnv(t, { VOWEN_COVER_MEASURE_EVENTS: undefined })
  const reporter = new CoverageMeasureReporter()

  reporter.onInit()
  reporter.onTestRunStart(['a'])
  reporter.onTestModuleStart({ relativeModuleId: 'a.test.ts' })
  reporter.onTestModuleEnd({
    relativeModuleId: 'a.test.ts',
    state: () => 'passed',
    diagnostic: () => ({
      environmentSetupDuration: 1,
      prepareDuration: 2,
      collectDuration: 3,
      setupDuration: 4,
      duration: 10,
    }),
  })
  reporter.onCoverage()
  reporter.onTestRunEnd(['a'], [], 'passed')
})

test('CoverageMeasureReporter writes JSONL events via default appendFileSync and performance.now', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-reporter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const eventsPath = path.join(dir, 'events.jsonl')
  setEnv(t, {
    VOWEN_COVER_MEASURE_EVENTS: eventsPath,
    VOWEN_LANE: 'fast',
    VOWEN_COVER_SHARD_SUITE: 'main',
  })

  const reporter = new CoverageMeasureReporter()
  reporter.onInit()
  reporter.onTestRunStart([{}, {}])
  reporter.onTestModuleStart({ relativeModuleId: 'src/foo.test.ts' })
  reporter.onTestModuleEnd({
    relativeModuleId: 'src/foo.test.ts',
    state: () => 'passed',
    diagnostic: () => ({
      environmentSetupDuration: 1.5,
      prepareDuration: 2.5,
      collectDuration: 3.5,
      setupDuration: 4.5,
      duration: 12,
    }),
  })
  reporter.onCoverage()
  reporter.onTestRunEnd([{}], ['err'], 'failed')

  const lines = readFileSync(eventsPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as Record<string, unknown>)

  assert.equal(lines.length, 6)
  assert.deepEqual(
    lines.map(entry => entry['event']),
    [
      'init',
      'test-run-start',
      'test-module-start',
      'test-module-end',
      'coverage',
      'test-run-end',
    ],
  )
  assert.equal(lines[0]!['lane'], 'fast')
  assert.equal(lines[0]!['suite'], 'main')
  assert.equal(lines[0]!['pid'], process.pid)
  assert.equal(typeof lines[0]!['elapsedMs'], 'number')
  assert.equal(lines[5]!['reason'], 'failed')
  assert.equal(lines[5]!['errors'], 1)
  assert.equal(lines[5]!['modules'], 1)
})

test('CoverageMeasureReporter uses injected output, clock, and append handler', t => {
  setEnv(t, {
    VOWEN_COVER_MEASURE_EVENTS: '/ignored/from-env.jsonl',
    VOWEN_LANE: 'mid',
    VOWEN_COVER_SHARD_SUITE: undefined,
  })
  const ticks = [100, 105, 112, 120, 135, 150, 175]
  let idx = 0
  const writes: Array<{ file: string; text: string }> = []

  const reporter = new CoverageMeasureReporter({
    output: '/custom/events.jsonl',
    now: () => ticks[idx++]!,
    append: (file, text) => {
      writes.push({ file, text })
    },
  })

  reporter.onInit()
  reporter.onTestRunStart(['m1', 'm2', 'm3'])
  reporter.onTestModuleStart({ relativeModuleId: 'test/a.test.mts' })
  reporter.onTestModuleEnd({
    relativeModuleId: 'test/a.test.mts',
    state: () => 'failed',
    diagnostic: () => ({
      environmentSetupDuration: 10,
      prepareDuration: 20,
      collectDuration: 30,
      setupDuration: 40,
      duration: 100,
    }),
  })
  reporter.onCoverage()
  reporter.onTestRunEnd(['m1'], [], 'interrupted')

  assert.equal(writes.length, 6)
  for (const write of writes) {
    assert.equal(write.file, '/custom/events.jsonl')
    assert.ok(write.text.endsWith('\n'))
  }
  const parsed = writes.map(w => JSON.parse(w.text) as Record<string, unknown>)
  assert.deepEqual(parsed[0], {
    event: 'init',
    pid: process.pid,
    lane: 'mid',
    time: 105,
    elapsedMs: 5,
  })
  assert.deepEqual(parsed[1], {
    event: 'test-run-start',
    pid: process.pid,
    lane: 'mid',
    time: 112,
    elapsedMs: 12,
    modules: 3,
  })
  assert.deepEqual(parsed[2], {
    event: 'test-module-start',
    pid: process.pid,
    lane: 'mid',
    time: 120,
    elapsedMs: 20,
    module: 'test/a.test.mts',
  })
  assert.deepEqual(parsed[3], {
    event: 'test-module-end',
    pid: process.pid,
    lane: 'mid',
    time: 135,
    elapsedMs: 35,
    module: 'test/a.test.mts',
    state: 'failed',
    diagnostic: {
      environmentSetupDuration: 10,
      prepareDuration: 20,
      collectDuration: 30,
      setupDuration: 40,
      duration: 100,
    },
  })
  assert.deepEqual(parsed[4], {
    event: 'coverage',
    pid: process.pid,
    lane: 'mid',
    time: 150,
    elapsedMs: 50,
  })
  assert.deepEqual(parsed[5], {
    event: 'test-run-end',
    pid: process.pid,
    lane: 'mid',
    time: 175,
    elapsedMs: 75,
    modules: 1,
    errors: 0,
    reason: 'interrupted',
  })
})
