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
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import test from 'node:test'

import {
  describeEmptyCollection,
  runBunCoverageLane,
} from '../../../../.vowen/scripts/cover/bun-lane.mts'
import type { BunLaneRunner } from '../../../../.vowen/scripts/cover/bun-lane.mts'
import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type { CoverConfig } from '../../../../.vowen/scripts/cover/discovery.mts'

function createLaneFixture(t: test.TestContext, prefix: string) {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repoRoot = path.join(base, 'repo')
  const coverageDir = path.join(repoRoot, 'coverage')
  const summaryPath = path.join(coverageDir, 'coverage-summary.json')
  const configPath = path.join(repoRoot, '.config/repo/vowen.json')
  mkdirSync(repoRoot, { recursive: true })
  return { base, repoRoot, coverageDir, summaryPath, configPath }
}

function writeRepoFile(root: string, rel: string, content: string): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function captureStderr(t: test.TestContext): string[] {
  const messages: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      messages.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
  )
  return messages
}

function sampleLcov(linesHit = 8, linesTotal = 10): string {
  return [
    'TN:',
    'SF:src/index.ts',
    'FN:1,main',
    'FNDA:1,main',
    'FNF:1',
    'FNH:1',
    `LF:${linesTotal}`,
    `LH:${linesHit}`,
    'end_of_record',
    '',
  ].join('\n')
}

test('describeEmptyCollection formats clear diagnostics for each empty reason', () => {
  const lcovPath = '/tmp/coverage/lcov.info'
  const missing = describeEmptyCollection(lcovPath, 'missing')
  assert.match(missing, /Where: \/tmp\/coverage\/lcov\.info/)
  assert.match(missing, /no lcov report was written/)

  const empty = describeEmptyCollection(lcovPath, 'empty')
  assert.match(empty, /exists but holds no file records/)

  const noLines = describeEmptyCollection(lcovPath, 'no-lines')
  assert.match(noLines, /holds file records but zero measurable lines/)
})

test('runBunCoverageLane refuses unsupported bun runner config before executing tests', async t => {
  const { repoRoot, coverageDir, summaryPath, configPath } = createLaneFixture(
    t,
    'vowen-bun-lane-limit-',
  )
  const stderr = captureStderr(t)

  let runnerCalls = 0
  const runner: BunLaneRunner = async () => {
    runnerCalls += 1
    return { exitCode: 0 }
  }

  const coverConfig: CoverConfig = {
    suites: { shared: {}, isolated: {} },
    thresholds: { branches: 80 },
  }

  const result = await runBunCoverageLane({
    configPath,
    coverConfig,
    coverageDir,
    repoRoot,
    runner,
    summaryPath,
  })

  assert.equal(runnerCalls, 0)
  assert.deepEqual(result, { aggregate: undefined, exitCode: 1, files: [] })
  const combined = stderr.join('')
  assert.match(combined, /multi-suite tier split/)
  assert.match(combined, /branches threshold/)
})

test('runBunCoverageLane handles lane selection: notApplicable, missing fast partition, no matched files, and matched files', async t => {
  const { repoRoot, coverageDir, summaryPath, configPath } = createLaneFixture(
    t,
    'vowen-bun-lane-select-',
  )
  const stderr = captureStderr(t)
  let runnerCalls = 0
  const runner: BunLaneRunner = async () => {
    runnerCalls += 1
    return { exitCode: 0 }
  }

  // No declared lanes -> mid lane is notApplicable
  const notApplicable = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    runner,
    summaryPath,
  })
  assert.equal(notApplicable.notApplicable, true)
  assert.equal(notApplicable.exitCode, 0)
  assert.equal(notApplicable.wallMs, 0)
  assert.equal(runnerCalls, 0)
  const timing = JSON.parse(
    readFileSync(path.join(coverageDir, 'bun-lane-timing.json'), 'utf8'),
  ) as { status: string; lane: string }
  assert.equal(timing.status, 'notApplicable')
  assert.equal(timing.lane, 'mid')

  // mid/slow declared without fast -> fast lane fails
  writeRepoFile(
    repoRoot,
    '.config/repo/vowen.json',
    JSON.stringify({ vitest: { lanes: { mid: ['test/mid/*.test.ts'] } } }),
  )
  const missingFast = await runBunCoverageLane({
    lane: 'fast',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    runner,
    summaryPath,
  })
  assert.equal(missingFast.exitCode, 1)
  assert.equal(runnerCalls, 0)
  assert.match(stderr.join(''), /requires an explicit fast test partition/)

  // mid lane glob matches only a directory (not a file) -> fails with no test files
  mkdirSync(path.join(repoRoot, 'test/mid/dir.test.ts'), { recursive: true })
  const noFiles = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    runner,
    summaryPath,
  })
  assert.equal(noFiles.exitCode, 1)
  assert.equal(runnerCalls, 0)
  assert.match(
    stderr.join(''),
    /Bun mid coverage patterns matched no test files\./,
  )

  // fast lane with explicit fast patterns matching a file + package.json test script
  writeRepoFile(
    repoRoot,
    '.config/repo/vowen.json',
    JSON.stringify({ vitest: { lanes: { fast: ['test/fast/*.test.ts'] } } }),
  )
  writeRepoFile(repoRoot, 'test/fast/a.test.ts', 'test("ok", () => {})')
  writeRepoFile(
    repoRoot,
    'package.json',
    JSON.stringify({ scripts: { test: 'node scripts/repo/test.mts' } }),
  )

  let capturedArgs: string[] = []
  let capturedTimeout = -1
  const policy: CoverageBudgetPolicy = {
    source: 'default',
    baseMs: { fast: 1000, mid: 2000, slow: 3000 },
    effectiveMs: { fast: 1500, mid: 2500, slow: 3500 },
    allowances: {},
  }
  const okRun = await runBunCoverageLane({
    lane: 'fast',
    budgetPolicy: policy,
    runBudgetMs: 1200,
    passthroughArgs: ['--bail'],
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async (args, opts) => {
      capturedArgs = args
      capturedTimeout = opts.timeoutMs
      writeRepoFile(repoRoot, 'coverage/lcov.info', sampleLcov(9, 10))
      return { exitCode: 0, stdout: ' 3 pass\n 0 fail\n' }
    },
  })
  assert.equal(okRun.exitCode, 0)
  assert.equal(capturedTimeout, 1200)
  assert.deepEqual(capturedArgs.slice(0, 2), ['run', 'test'])
  assert.ok(capturedArgs.includes('--bail'))
  assert.ok(capturedArgs.includes('./test/fast/a.test.ts'))
  assert.deepEqual(okRun.tests, { passed: 3, failed: 0, total: 3 })
})

test('runBunCoverageLane deletes stale outputs, handles timeouts, and logs runner failures', async t => {
  const { repoRoot, coverageDir, summaryPath, configPath } = createLaneFixture(
    t,
    'vowen-bun-lane-timeout-',
  )
  const stderr = captureStderr(t)

  // Write stale lcov and summary before run
  const staleLcov = writeRepoFile(
    repoRoot,
    'coverage/lcov.info',
    sampleLcov(10, 10),
  )
  writeRepoFile(repoRoot, 'coverage/coverage-summary.json', '{"stale":true}')

  // Explicit timedOut: true with child exitCode 0 -> flips to exitCode 1
  const timedOutRes = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    budgetMs: 5000,
    runner: async () => {
      assert.equal(existsSync(staleLcov), false)
      assert.equal(existsSync(summaryPath), false)
      return {
        exitCode: 0,
        timedOut: true,
        stdout: '1 pass\n0 fail\n',
      }
    },
  })
  assert.equal(timedOutRes.timedOut, true)
  assert.equal(timedOutRes.exitCode, 1)
  assert.match(stderr.join(''), /Bun fast coverage exceeded 5000ms/)
  const timingTimedOut = JSON.parse(
    readFileSync(path.join(coverageDir, 'bun-lane-timing.json'), 'utf8'),
  ) as { status: string; artifacts: { lcov?: string } }
  assert.equal(timingTimedOut.status, 'timed-out')
  assert.equal(timingTimedOut.artifacts.lcov, undefined)

  // Wall clock exceeding budgetMs triggers timeout and logs non-empty failure output
  let tick = 0
  t.mock.method(performance, 'now', () => {
    tick += 1
    return tick === 1 ? 100 : 250
  })
  const wallExceeded = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runBudgetMs: 50,
    runner: async () => ({
      exitCode: 2,
      stdout: 'test output',
      stderr: 'boom error',
    }),
  })
  assert.equal(wallExceeded.timedOut, true)
  assert.equal(wallExceeded.exitCode, 2)
  assert.match(stderr.join(''), /test output\nboom error/)
  assert.match(stderr.join(''), /Bun fast coverage exceeded 50ms/)

  // Non-zero exitCode with empty output does not emit blank line, still returns exitCode
  const emptyErrRes = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runBudgetMs: 10_000,
    runner: async () => ({
      exitCode: 3,
      stdout: '   ',
      stderr: '',
    }),
  })
  assert.equal(emptyErrRes.exitCode, 3)
  assert.equal(emptyErrRes.timedOut, false)
})

test('runBunCoverageLane rejects empty collection on fast lane and allows auxiliary lane when tests pass', async t => {
  const { repoRoot, coverageDir, summaryPath, configPath } = createLaneFixture(
    t,
    'vowen-bun-lane-empty-',
  )
  const stderr = captureStderr(t)

  // Fast lane: missing lcov
  const missingFast = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => ({ exitCode: 0, stdout: '1 pass\n0 fail\n' }),
  })
  assert.equal(missingFast.exitCode, 1)
  assert.match(stderr.join(''), /no lcov report was written/)

  // Fast lane: empty lcov (no records)
  const emptyFast = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', '\n')
      return { exitCode: 0 }
    },
  })
  assert.equal(emptyFast.exitCode, 1)
  assert.match(stderr.join(''), /holds no file records/)

  // Fast lane: zero measurable lines
  const noLinesFast = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', sampleLcov(0, 0))
      return { exitCode: 0 }
    },
  })
  assert.equal(noLinesFast.exitCode, 1)
  assert.match(stderr.join(''), /zero measurable lines/)

  // Auxiliary lane (mid) with passing tests: missing, empty, and zero-line lcov all pass
  writeRepoFile(
    repoRoot,
    '.config/repo/vowen.json',
    JSON.stringify({ vitest: { lanes: { mid: ['test/mid/*.test.ts'] } } }),
  )
  writeRepoFile(repoRoot, 'test/mid/aux.test.ts', 'test("aux", () => {})')

  const auxMissing = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => ({ exitCode: 0, stdout: '2 pass\n0 fail\n' }),
  })
  assert.equal(auxMissing.exitCode, 0)
  assert.deepEqual(auxMissing.tests, { passed: 2, failed: 0, total: 2 })

  const auxEmpty = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', '')
      return { exitCode: 0, stderr: '1 pass\n0 fail\n' }
    },
  })
  assert.equal(auxEmpty.exitCode, 0)

  const auxNoLines = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', sampleLcov(0, 0))
      return { exitCode: 0, stdout: '4 pass\n0 fail\n' }
    },
  })
  assert.equal(auxNoLines.exitCode, 0)
  assert.equal(auxNoLines.aggregate, undefined)
  assert.equal(auxNoLines.files.length, 1)

  // Auxiliary lane with 0 pass or 1 fail does NOT bypass empty coverage check
  const auxZeroPassed = await runBunCoverageLane({
    lane: 'mid',
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => ({ exitCode: 0, stdout: '0 pass\n0 fail\n' }),
  })
  assert.equal(auxZeroPassed.exitCode, 1)
})

test('runBunCoverageLane writes coverage summary, warns on per-file threshold breach, and preserves failed exit code', async t => {
  const { repoRoot, coverageDir, summaryPath, configPath } = createLaneFixture(
    t,
    'vowen-bun-lane-ok-',
  )
  const stderr = captureStderr(t)

  const passRes = await runBunCoverageLane({
    configPath,
    coverConfig: {
      perFileThresholds: {
        'src/index.ts': { lines: 95 },
      },
    },
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', sampleLcov(8, 10))
      return { exitCode: 0, stdout: '5 pass\n0 fail\n' }
    },
  })

  assert.equal(passRes.exitCode, 0)
  assert.equal(passRes.aggregate?.lines, '80.00')
  assert.equal(passRes.files.length, 1)
  assert.match(
    stderr.join(''),
    /::warning::Per-file coverage below floor: src\/index\.ts lines 80\.00% < 95%/,
  )

  const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as {
    total: { lines: { pct: number } }
    'src/index.ts': { lines: { pct: number } }
  }
  assert.equal(summary.total.lines.pct, 80)
  assert.equal(summary['src/index.ts'].lines.pct, 80)

  const timingPassed = JSON.parse(
    readFileSync(path.join(coverageDir, 'bun-lane-timing.json'), 'utf8'),
  ) as { status: string; artifacts: { lcov?: string } }
  assert.equal(timingPassed.status, 'passed')
  assert.equal(timingPassed.artifacts.lcov, path.join(coverageDir, 'lcov.info'))

  // Non-zero child exitCode with valid lcov still writes timing with status: 'failed'
  const failWithLcov = await runBunCoverageLane({
    configPath,
    coverConfig: {},
    coverageDir,
    repoRoot,
    summaryPath,
    runner: async () => {
      writeRepoFile(repoRoot, 'coverage/lcov.info', sampleLcov(10, 10))
      return { exitCode: 1 }
    },
  })
  assert.equal(failWithLcov.exitCode, 1)
  const timingFailed = JSON.parse(
    readFileSync(path.join(coverageDir, 'bun-lane-timing.json'), 'utf8'),
  ) as { status: string }
  assert.equal(timingFailed.status, 'failed')
})
