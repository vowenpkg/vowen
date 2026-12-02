import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import { resolveCoverageBudgets } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type { CoverageCapacitySession } from '../../../../.vowen/scripts/cover/lane-budget.mts'
import {
  capacityCoveragePolicy,
  createSuiteBudget,
  mergeLaneReports,
  readDeclaredLanes,
  reportedSuiteSpentMs,
  runInstrumentedLanes,
  SuiteBudget,
} from '../../../../.vowen/scripts/cover/lane-budget.mts'
import { MAX_CAPACITY_TIMEOUT_MS } from '../../../../.vowen/scripts/test/runtime/budget.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lane-budget-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeCapacity(multiplier = 2): CoverageCapacitySession & {
  refreshes: Array<readonly string[] | undefined>
} {
  const refreshes: Array<readonly string[] | undefined> = []
  return {
    refreshes,
    async refresh(args?: readonly string[] | undefined) {
      refreshes.push(args)
      return {
        refused: false,
        baseMs: 1000,
        effectiveMs: 1000 * multiplier,
        multiplier,
        reason: 'measured-battery',
      }
    },
    budget(baseMs: number) {
      return {
        refused: false,
        baseMs,
        effectiveMs: baseMs * multiplier,
        multiplier,
        reason: 'measured-battery',
      }
    },
  }
}

function makePolicy(): CoverageBudgetPolicy {
  return {
    baseMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    effectiveMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    allowances: {},
  }
}

test('capacityCoveragePolicy returns original policy without capacity and scales non-allowed lanes with capacity', () => {
  const basePolicy: CoverageBudgetPolicy = {
    baseMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    effectiveMs: { fast: 15_000, mid: 30_000, slow: 60_000 },
    allowances: {
      fast: {
        maxMs: 15_000,
        reason: 'measured',
        created: '2026-06-01',
        expires: '2026-07-01',
      },
    },
  }

  assert.equal(capacityCoveragePolicy(basePolicy), basePolicy)

  const scaled = capacityCoveragePolicy(basePolicy, {
    capacity: makeCapacity(2),
  })
  assert.deepEqual(scaled.effectiveMs, {
    fast: 15_000,
    mid: 60_000,
    slow: 120_000,
  })

  const allAllowed: CoverageBudgetPolicy = {
    baseMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    effectiveMs: { fast: 15_000, mid: 35_000, slow: 65_000 },
    allowances: {
      fast: {
        maxMs: 15_000,
        reason: 'a',
        created: '2026-06-01',
        expires: '2026-07-01',
      },
      mid: {
        maxMs: 35_000,
        reason: 'b',
        created: '2026-06-01',
        expires: '2026-07-01',
      },
      slow: {
        maxMs: 65_000,
        reason: 'c',
        created: '2026-06-01',
        expires: '2026-07-01',
      },
    },
  }
  const scaledAllowed = capacityCoveragePolicy(allAllowed, {
    capacity: makeCapacity(3),
  })
  assert.deepEqual(scaledAllowed.effectiveMs, {
    fast: 15_000,
    mid: 35_000,
    slow: 65_000,
  })
})

test('SuiteBudget validates runtimeMaxMs, computes totalMs/policy, and tracks remaining time', async () => {
  for (const invalid of [0, -5, 1.5, MAX_CAPACITY_TIMEOUT_MS + 1, Number.NaN]) {
    assert.throws(
      () => new SuiteBudget(50_000, 10_000, { runtimeMaxMs: invalid }),
      {
        name: 'RangeError',
        message: /Invalid coverage runtime maximum/,
      },
    )
  }

  const plain = new SuiteBudget(50_000, 8000)
  assert.equal(plain.totalMs, 50_000)
  assert.equal(plain.policy.effectiveMs.fast, 8000)
  await plain.refresh(['--foo'])
  assert.ok(plain.remainingRunMs() <= 50_000)
  assert.equal(plain.remaining('fast'), 8000)
  plain.record('fast', 3000)
  assert.equal(plain.remaining('fast'), 5000)
  plain.record('mid', 45_000)
  assert.equal(plain.remaining('fast'), 2000)

  const capped = new SuiteBudget(50_000, 10_000, {
    policy: makePolicy(),
    startedAt: 1000,
    runtimeMaxMs: 12_000,
  })
  assert.equal(capped.totalMs, 12_000)
  assert.deepEqual(capped.policy.effectiveMs, {
    fast: 12_000,
    mid: 12_000,
    slow: 12_000,
  })
  assert.equal(capped.remainingRunMs(500), 12_000)
  assert.equal(capped.remainingRunMs(5000), 8000)
  assert.equal(capped.remainingRunMs(20_000), 0)

  const capacity = makeCapacity(2)
  const allowancePolicy: CoverageBudgetPolicy = {
    baseMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    effectiveMs: { fast: 10_000, mid: 30_000, slow: 60_000 },
    allowances: {
      slow: {
        maxMs: 150_000,
        reason: 'measured',
        created: '2026-06-01',
        expires: '2026-07-01',
      },
    },
  }
  const withCapacity = new SuiteBudget(40_000, 10_000, {
    policy: allowancePolicy,
    capacity,
  })
  assert.equal(withCapacity.totalMs, 150_000)
  await withCapacity.refresh(['a.test.mts'])
  assert.deepEqual(capacity.refreshes, [['a.test.mts']])
})

test('mergeLaneReports folds file coverage entries across reports', () => {
  const loc0 = { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } }
  const loc1 = { start: { line: 2, column: 0 }, end: { line: 2, column: 10 } }
  const fn0 = { name: 'fn0', decl: loc0, loc: loc0, line: 1 }
  const br0 = { type: 'if', loc: loc0, locations: [loc0, loc1], line: 1 }
  const merged = mergeLaneReports([
    {
      'src/a.mts': {
        s: { '0': 1, '1': 0 },
        b: { '0': [1, 0] },
        f: { '0': 1 },
        statementMap: { '0': loc0, '1': loc1 },
        fnMap: { '0': fn0 },
        branchMap: { '0': br0 },
      },
    },
    {
      'src/a.mts': {
        s: { '0': 0, '1': 2 },
        b: { '0': [0, 3] },
        f: { '0': 2 },
        statementMap: { '0': loc0, '1': loc1 },
        fnMap: { '0': fn0 },
        branchMap: { '0': br0 },
      },
      'src/b.mts': {
        s: { '0': 1 },
        b: {},
        f: { '0': 1 },
        statementMap: { '0': loc0 },
        fnMap: { '0': fn0 },
        branchMap: {},
      },
    },
  ])

  assert.deepEqual(merged['src/a.mts']?.s, { '0': 1, '1': 2 })
  assert.deepEqual(merged['src/a.mts']?.b, { '0': [1, 3] })
  assert.deepEqual(merged['src/a.mts']?.f, { '0': 2 })
  assert.deepEqual(merged['src/b.mts']?.s, { '0': 1 })
})

test('readDeclaredLanes reads .config/repo/vowen.json, falls back to .vowen.json, and defaults empty', t => {
  const emptyRoot = makeTempDir(t)
  assert.deepEqual(readDeclaredLanes(emptyRoot), {})

  const fallbackRoot = makeTempDir(t)
  writeFileSync(
    path.join(fallbackRoot, '.vowen.json'),
    JSON.stringify({ vitest: { lanes: { mid: ['test/mid/**/*.test.mts'] } } }),
  )
  assert.deepEqual(readDeclaredLanes(fallbackRoot), {
    mid: ['test/mid/**/*.test.mts'],
  })

  const fallbackNoLanes = makeTempDir(t)
  writeFileSync(path.join(fallbackNoLanes, '.vowen.json'), JSON.stringify({}))
  assert.deepEqual(readDeclaredLanes(fallbackNoLanes), {})

  const configRoot = makeTempDir(t)
  mkdirSync(path.join(configRoot, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(configRoot, '.config', 'repo', 'vowen.json'),
    JSON.stringify({
      vitest: { lanes: { slow: ['test/slow/**/*.test.mts'] } },
    }),
  )
  writeFileSync(
    path.join(configRoot, '.vowen.json'),
    JSON.stringify({ vitest: { lanes: { mid: ['ignored'] } } }),
  )
  assert.deepEqual(readDeclaredLanes(configRoot), {
    slow: ['test/slow/**/*.test.mts'],
  })
})

test('createSuiteBudget reads repository policy or uses explicit policy override', t => {
  const repoRoot = makeTempDir(t)
  mkdirSync(path.join(repoRoot, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ vitest: { testBudgetMs: 6000 } }),
  )

  const fromDisk = createSuiteBudget(repoRoot, 50_000)
  assert.equal(fromDisk.policy.baseMs.fast, 6000)

  const customPolicy = resolveCoverageBudgets({
    configuredFast: 4000,
    today: '2026-06-15',
  })
  const fromOverride = createSuiteBudget(repoRoot, 40_000, {
    policy: customPolicy,
  })
  assert.equal(fromOverride.policy.baseMs.fast, 4000)
})

test('reportedSuiteSpentMs aggregates valid lane timings and ignores missing or invalid rows', t => {
  const dir = makeTempDir(t)
  assert.deepEqual(reportedSuiteSpentMs(path.join(dir, 'missing.json')), {})

  const noLanes = path.join(dir, 'no-lanes.json')
  writeFileSync(noLanes, JSON.stringify({}))
  assert.deepEqual(reportedSuiteSpentMs(noLanes), {})

  const timingsFile = path.join(dir, 'timings.json')
  writeFileSync(
    timingsFile,
    JSON.stringify({
      lanes: [
        { lane: 'fast', wallMs: 120 },
        { lane: 'fast', wallMs: 80 },
        { lane: 'mid', wallMs: 300 },
        { lane: 'slow', wallMs: 0 },
        { lane: 'slow', wallMs: -5 },
        { lane: 'fast', wallMs: Number.POSITIVE_INFINITY },
        { lane: 'unknown', wallMs: 500 },
      ],
    }),
  )
  assert.deepEqual(reportedSuiteSpentMs(timingsFile), {
    fast: 200,
    mid: 300,
    slow: 0,
  })
})

test('runInstrumentedLanes executes main and isolated suites, clears stale outputs, and merges reports', async t => {
  const dir = makeTempDir(t)
  const root = path.join(dir, 'repo')
  const outputDir = path.join(dir, 'out')
  const scratchFinal = path.join(dir, 'scratch', 'coverage-final.json')
  mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })
  mkdirSync(outputDir, { recursive: true })
  mkdirSync(path.dirname(scratchFinal), { recursive: true })
  writeFileSync(
    path.join(root, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ vitest: { lanes: { mid: ['test/mid/**/*.test.mts'] } } }),
  )

  // Pre-seed stale artifacts so clearInstrumentedOutputs deletes them
  writeFileSync(path.join(outputDir, 'tests.fast.main.json'), 'stale')
  writeFileSync(path.join(outputDir, 'coverage-final.fast.main.json'), 'stale')
  writeFileSync(scratchFinal, 'stale')

  const calls: Array<{ args: string[]; lane: string; suite: string }> = []
  const updates: number[] = []
  let tick = 100
  const capacity = makeCapacity(2)
  const budget = new SuiteBudget(200_000, 10_000, {
    policy: makePolicy(),
    capacity,
  })

  const outcome = await runInstrumentedLanes({
    root,
    outputDir,
    lanes: ['fast', 'mid', 'slow'],
    budget,
    mainArgs: ['run', '--reporter', 'dot'],
    isolatedArgs: ['run', '--reporter=json'],
    scratchFinal,
    now: () => {
      tick += 50
      return tick
    },
    onTimingsUpdated: timings => {
      updates.push(timings.length)
    },
    run: async (args, lane, _timeoutMs, suite) => {
      calls.push({ args, lane, suite })
      const outputArg = args.find(arg => arg.startsWith('--outputFile='))!
      const reportFile = outputArg.slice('--outputFile='.length)
      writeFileSync(
        reportFile,
        JSON.stringify({
          numPassedTests: 1,
          numFailedTests: 0,
          numTotalTests: 1,
          testResults: [{ name: `${lane}.${suite}.test.mts` }],
        }),
      )
      writeFileSync(
        scratchFinal,
        JSON.stringify({
          [`src/${lane}-${suite}.mts`]: {
            s: { '0': 1 },
            b: {},
            f: { '0': 1 },
          },
        }),
      )
      return {
        exitCode: 0,
        stdout: `${lane}:${suite}:out`,
        stderr: '',
      }
    },
  })

  assert.equal(outcome.main.exitCode, 0)
  assert.equal(outcome.isolated?.exitCode, 0)
  assert.equal(updates.length, 4)
  assert.equal(calls.length, 4)
  assert.equal(
    calls[0]?.args.includes('--reporter=default'),
    false,
    'explicit --reporter suppresses default',
  )
  assert.equal(calls[0]?.args.includes('--reporter=json'), true)
  assert.equal(
    calls[1]?.args.filter(arg => arg.startsWith('--reporter')).length,
    1,
    'existing --reporter=json is not duplicated',
  )

  const statuses = outcome.lanes.map(row => [row.lane, row.status])
  assert.deepEqual(statuses, [
    ['fast', 'passed'],
    ['mid', 'passed'],
    ['slow', 'notApplicable'],
  ])
  assert.equal(outcome.lanes[0]?.capacity?.length, 2)
  assert.equal(outcome.lanes[0]?.wallMs, 100)
  assert.equal(outcome.lanes[2]?.wallMs, 0)
  assert.equal(
    existsSync(path.join(outputDir, 'coverage-final.main.json')),
    true,
  )
  assert.equal(
    existsSync(path.join(outputDir, 'coverage-final.isolated.json')),
    true,
  )
  assert.match(
    readFileSync(path.join(outputDir, 'suite.fast.main.log'), 'utf8'),
    /fast:main:out/,
  )
})

test('runInstrumentedLanes handles timeouts, empty filters, shard partitions, and zero-testcase suites', async t => {
  const dir = makeTempDir(t)
  const root = path.join(dir, 'repo')
  mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(root, '.config', 'repo', 'vowen.json'),
    JSON.stringify({
      vitest: {
        lanes: {
          mid: ['test/mid/**/*.test.mts'],
          slow: ['test/slow/**/*.test.mts'],
        },
      },
    }),
  )

  // 1) Filtered run where zero tests execute across all lanes
  const filteredDir = path.join(dir, 'filtered')
  const filteredScratch = path.join(filteredDir, 'scratch.json')
  mkdirSync(filteredDir, { recursive: true })
  const filteredResult = await runInstrumentedLanes({
    allowFilteredEmptySuites: true,
    root,
    outputDir: filteredDir,
    lanes: ['fast', 'mid'],
    budget: new SuiteBudget(50_000, 10_000, { policy: makePolicy() }),
    mainArgs: ['run'],
    scratchFinal: filteredScratch,
    run: async args => {
      assert.equal(args.includes('--passWithNoTests'), true)
      assert.equal(args.includes('--reporter=default'), true)
      assert.equal(args.includes('--reporter=json'), true)
      const reportFile = args
        .find(arg => arg.startsWith('--outputFile='))!
        .slice('--outputFile='.length)
      writeFileSync(
        reportFile,
        JSON.stringify({
          numPassedTests: 0,
          numFailedTests: 0,
          numTotalTests: 0,
          testResults: [],
        }),
      )
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(filteredResult.main.exitCode, 1)
  assert.match(
    filteredResult.main.stderr,
    /Coverage filter selected no tests\./,
  )
  assert.equal(
    existsSync(path.join(filteredDir, 'coverage-final.main.json')),
    false,
  )

  // 2) Unfiltered run: mid empty fails, slow has file with 0 test cases (fails),
  // and preserves prior failed status across isolated suite
  const unallowedDir = path.join(dir, 'unallowed')
  const unallowedScratch = path.join(unallowedDir, 'scratch.json')
  mkdirSync(unallowedDir, { recursive: true })
  const unallowedResult = await runInstrumentedLanes({
    root,
    outputDir: unallowedDir,
    lanes: ['fast', 'mid', 'slow'],
    budget: new SuiteBudget(100_000, 10_000, { policy: makePolicy() }),
    mainArgs: ['run'],
    isolatedArgs: ['run'],
    scratchFinal: unallowedScratch,
    run: async (args, lane, _timeout, suite) => {
      const reportFile = args
        .find(arg => arg.startsWith('--outputFile='))!
        .slice('--outputFile='.length)
      if (lane === 'fast') {
        writeFileSync(
          reportFile,
          JSON.stringify({
            numPassedTests: 1,
            numFailedTests: 0,
            numTotalTests: 1,
            testResults: [{ name: 'fast.test.mts' }],
          }),
        )
        writeFileSync(unallowedScratch, JSON.stringify({ 'fast.mts': {} }))
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (lane === 'slow' && suite === 'main') {
        writeFileSync(
          reportFile,
          JSON.stringify({
            numPassedTests: 0,
            numFailedTests: 0,
            numTotalTests: 0,
            testResults: [{ name: 'empty.test.mts' }],
          }),
        )
        writeFileSync(unallowedScratch, JSON.stringify({ 'a.mts': {} }))
        return { exitCode: 1, stdout: '', stderr: '' }
      }
      writeFileSync(
        reportFile,
        JSON.stringify({
          numPassedTests: 0,
          numFailedTests: 0,
          numTotalTests: 0,
          testResults: [],
        }),
      )
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(unallowedResult.lanes[0]?.status, 'passed')
  assert.equal(unallowedResult.lanes[1]?.status, 'failed')
  assert.equal(unallowedResult.lanes[2]?.status, 'failed')
  assert.match(
    unallowedResult.main.stderr,
    /slow lane executed no test cases\./,
  )

  // 3) Empty shard partitions allow declared mid lane to stay notApplicable,
  // filtered empty fast lane stays notApplicable, and timeout aborts remaining lanes
  const shardDir = path.join(dir, 'shard')
  const shardScratch = path.join(shardDir, 'scratch.json')
  mkdirSync(shardDir, { recursive: true })
  let clock = 0
  const timedOutResult = await runInstrumentedLanes({
    emptyShardPartitions: [
      { lane: 'mid', suite: 'main' },
      { lane: 'mid', suite: 'isolated' },
    ],
    root,
    outputDir: shardDir,
    lanes: ['mid', 'slow', 'fast'],
    budget: new SuiteBudget(50_000, 10_000, { policy: makePolicy() }),
    mainArgs: ['run'],
    isolatedArgs: ['run'],
    scratchFinal: shardScratch,
    now: () => {
      clock += 40_000
      return clock
    },
    run: async (args, lane) => {
      const reportFile = args
        .find(arg => arg.startsWith('--outputFile='))!
        .slice('--outputFile='.length)
      if (lane === 'mid') {
        clock -= 40_000 // keep mid within budget
        writeFileSync(
          reportFile,
          JSON.stringify({
            numPassedTests: 0,
            numFailedTests: 0,
            numTotalTests: 0,
            testResults: [],
          }),
        )
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      writeFileSync(
        reportFile,
        JSON.stringify({
          numPassedTests: 1,
          numFailedTests: 0,
          numTotalTests: 1,
          testResults: [{ name: 'slow.test.mts' }],
        }),
      )
      writeFileSync(shardScratch, JSON.stringify({ 's.mts': {} }))
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  })

  assert.equal(timedOutResult.lanes.length, 2)
  assert.equal(timedOutResult.lanes[0]?.status, 'notApplicable')
  assert.equal(timedOutResult.lanes[1]?.status, 'timedOut')
  assert.equal(timedOutResult.isolated?.timedOut, true)
  assert.equal(timedOutResult.isolated?.exitCode, 1)

  // 4) Filtered empty lane without isolatedArgs marks fast and mid as notApplicable
  const filteredEmptyDir = path.join(dir, 'filtered-empty-pass')
  const filteredEmptyScratch = path.join(filteredEmptyDir, 'scratch.json')
  mkdirSync(filteredEmptyDir, { recursive: true })
  const filteredEmptyPass = await runInstrumentedLanes({
    allowFilteredEmptySuites: true,
    root,
    outputDir: filteredEmptyDir,
    lanes: ['fast', 'mid'],
    budget: new SuiteBudget(50_000, 10_000, { policy: makePolicy() }),
    mainArgs: ['run'],
    scratchFinal: filteredEmptyScratch,
    run: async (args, lane) => {
      const reportFile = args
        .find(arg => arg.startsWith('--outputFile='))!
        .slice('--outputFile='.length)
      if (lane === 'fast') {
        writeFileSync(
          reportFile,
          JSON.stringify({
            numPassedTests: 0,
            numFailedTests: 0,
            numTotalTests: 0,
            testResults: [],
          }),
        )
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      writeFileSync(
        reportFile,
        JSON.stringify({
          numPassedTests: 1,
          numFailedTests: 0,
          numTotalTests: 1,
          testResults: [{ name: 'mid.test.mts' }],
        }),
      )
      writeFileSync(filteredEmptyScratch, JSON.stringify({ 'm.mts': {} }))
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(filteredEmptyPass.lanes[0]?.status, 'notApplicable')
  assert.equal(filteredEmptyPass.lanes[1]?.status, 'passed')
  assert.equal(filteredEmptyPass.main.exitCode, 0)
})
