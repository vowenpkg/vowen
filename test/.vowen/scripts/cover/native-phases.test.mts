import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveCoverageBudgets } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type {
  LaneCommandResult,
  LaneRunContext,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'
import {
  jsonLines,
  NativePhases,
  nativeTestCounts,
  parseCoverageEnv,
} from '../../../../.vowen/scripts/cover/native-phases.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-phases-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeLogger() {
  const errors: string[] = []
  return {
    errors,
    logger: {
      error: (m: string) => {
        errors.push(m)
      },
      warn: () => {},
      log: () => {},
    },
  }
}

function makeContext(
  repoRoot: string,
  overrides: Partial<LaneRunContext> = {},
): { ctx: LaneRunContext; errors: string[] } {
  const { errors, logger } = makeLogger()
  const ctx: LaneRunContext = {
    budgetPolicy: resolveCoverageBudgets({ today: '2026-01-01' }),
    paths: ['crates/a'],
    repoRoot,
    scratchDir: path.join(repoRoot, 'scratch'),
    detailDir: path.join(repoRoot, 'detail'),
    runner: async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
    }),
    logger,
    ...overrides,
  }
  return { ctx, errors }
}

test('nativeTestCounts parses rust, cpp, go, and unrecognized outputs', () => {
  assert.deepEqual(
    nativeTestCounts(
      'running 14 tests\ntest result: ok. 12 passed; 2 failed; 0 ignored',
    ),
    { passed: 12, failed: 2, total: 14 },
  )
  assert.deepEqual(nativeTestCounts('test result: ok. 0 passed; 0 failed'), {
    passed: 0,
    failed: 0,
    total: 0,
  })
  assert.deepEqual(
    nativeTestCounts('80% tests passed, 1 tests failed out of 5'),
    {
      passed: 4,
      failed: 1,
      total: 5,
    },
  )
  assert.deepEqual(nativeTestCounts('0 tests failed out of 0'), {
    passed: 0,
    failed: 0,
    total: 0,
  })
  assert.deepEqual(
    nativeTestCounts(
      '=== RUN TestA\n--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n--- PASS: TestC (0.00s)\n',
    ),
    { passed: 2, failed: 1, total: 3 },
  )
  assert.equal(nativeTestCounts('no test output here'), undefined)
})

test('NativePhases constructor defaults budgetPolicy and spentMs when omitted', t => {
  const dir = makeTempDir(t)
  const { ctx } = makeContext(dir, {
    budgetPolicy: undefined,
    spentMs: undefined,
  })
  const phases = new NativePhases(ctx)
  assert.ok(phases.policy.effectiveMs.fast > 0)
  assert.deepEqual(phases.spentMs, {})
})

test('NativePhases.requireExecutionBudget checks remaining lane budgets and marks exhausted rows', t => {
  const dir = makeTempDir(t)
  const policy = resolveCoverageBudgets({ today: '2026-01-01' })

  const ok = makeContext(dir, {
    budgetPolicy: policy,
    spentMs: { fast: policy.effectiveMs.fast, mid: 0 },
  })
  const okPhases = new NativePhases(ok.ctx)
  assert.equal(okPhases.requireExecutionBudget(['fast', 'mid']), true)
  assert.equal(ok.errors.length, 0)

  const exhausted = makeContext(dir, {
    budgetPolicy: policy,
    spentMs: { fast: policy.effectiveMs.fast, slow: policy.effectiveMs.slow },
  })
  const exhaustedPhases = new NativePhases(exhausted.ctx)
  // Pre-seed one existing row to cover both existing-row and new-row branches.
  exhaustedPhases.timing.executions.push({
    lane: 'fast',
    budgetMs: policy.effectiveMs.fast,
    wallMs: 100,
    executors: 1,
    timedOut: false,
  })
  assert.equal(exhaustedPhases.requireExecutionBudget(['fast', 'slow']), false)
  assert.deepEqual(exhausted.errors, [
    'Native execution budget exhausted before preparation',
  ])
  assert.equal(exhaustedPhases.timing.executions[0]?.timedOut, true)
  assert.equal(exhaustedPhases.timing.executions[1]?.timedOut, true)
  assert.equal(exhaustedPhases.timing.executions[1]?.executors, 0)
})

test('NativePhases.run handles prepare, report, execution accounting, timeouts, errors, and test snapshots', async t => {
  const dir = makeTempDir(t)
  const policy = resolveCoverageBudgets({ today: '2026-01-01' })
  let clock = 1000
  const calls: Array<{ cmd: string; timeoutMs: number | undefined }> = []
  let nextBehavior: () => Promise<LaneCommandResult> = async () => ({
    exitCode: 0,
    stdout: 'test result: ok. 3 passed; 0 failed',
    stderr: '',
  })

  const { ctx, errors } = makeContext(dir, {
    budgetPolicy: policy,
    now: () => {
      clock += 25
      return clock
    },
    runner: async (cmd, _args, config) => {
      calls.push({ cmd, timeoutMs: config.timeoutMs })
      return await nextBehavior()
    },
  })

  const phases = new NativePhases(ctx)
  const prep = await phases.run('prepare', 'cargo', ['test', '--no-run'], dir)
  assert.equal(prep.exitCode, 0)
  assert.equal(phases.timing.preparationWallMs, 25)
  assert.equal(calls[0]?.timeoutMs, 30 * 60 * 1000)

  const rep = await phases.run('report', 'cargo', ['llvm-cov'], dir)
  assert.equal(rep.exitCode, 0)
  assert.equal(phases.timing.reportWallMs, 25)

  // First fast execution: accumulates tests.
  const run1 = await phases.run('fast', 'bin1', [], dir)
  assert.equal(run1.exitCode, 0)
  assert.equal(phases.executedCount(), 1)
  assert.deepEqual(phases.snapshotTests(), { fast: 3 })
  assert.equal(phases.requireTestsSince({}, ['fast', 'fast']), 0)

  // Second fast execution reuses row and accumulates more tests.
  nextBehavior = async () => ({
    exitCode: 0,
    stdout: 'test result: ok. 2 passed; 1 failed',
    stderr: '',
  })
  const run2 = await phases.run('fast', 'bin2', [], dir)
  assert.equal(run2.exitCode, 0)
  assert.equal(phases.executedCount(), 2)
  assert.deepEqual(phases.snapshotTests(), { fast: 6 })
  assert.equal(phases.requireTestsSince({ fast: 6 }, ['fast']), 1)
  assert.equal(
    errors.at(-1),
    'Declared native root has no executed tests in selected lane: fast',
  )

  // Exit 0 without test-count evidence turns into exitCode 1 and logs stderr.
  nextBehavior = async () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
  const noEvidence = await phases.run('mid', 'bin-no-ev', [], dir)
  assert.equal(noEvidence.exitCode, 1)
  assert.match(
    noEvidence.stderr,
    /Native executor returned no test-count evidence/,
  )
  // snapshotTests falls back to 0 when row.tests is undefined.
  assert.equal(phases.snapshotTests().mid, 0)

  // Non-zero exit with stdout only logs stdout; non-zero with empty stdout/stderr logs fallback message.
  nextBehavior = async () => ({
    exitCode: 2,
    stdout: 'stdout failure line',
    stderr: '',
  })
  const stdoutFail = await phases.run('mid', 'bin-stdout', [], dir)
  assert.equal(stdoutFail.exitCode, 2)
  assert.equal(errors.at(-1), 'stdout failure line')

  nextBehavior = async () => ({
    exitCode: 3,
    stdout: '',
    stderr: '',
  })
  const silentFail = await phases.run('mid', 'bin-silent', [], dir)
  assert.equal(silentFail.exitCode, 3)
  assert.equal(errors.at(-1), 'Native command failed: bin-silent')

  // Runner throwing is caught and logged.
  nextBehavior = async () => {
    throw new Error('runner exploded')
  }
  const threw = await phases.run('mid', 'bin-throw', [], dir)
  assert.equal(threw.exitCode, 1)
  assert.match(threw.stderr, /runner exploded/)

  // Runner reporting timedOut clamps spentMs to at least budgetMs and subsequent calls short-circuit.
  nextBehavior = async () => ({
    exitCode: 124,
    stdout: '',
    stderr: 'timed out',
    timedOut: true,
  })
  const timedOutRun = await phases.run('mid', 'bin-timeout', [], dir)
  assert.equal(timedOutRun.exitCode, 124)
  assert.equal(timedOutRun.timedOut, true)
  assert.equal(phases.spentMs.mid, policy.effectiveMs.mid)

  // Calling again on already-timedOut lane returns budget exhausted without calling runner.
  const callsBefore = calls.length
  const shortCircuited = await phases.run('mid', 'bin-skip', [], dir)
  assert.equal(calls.length, callsBefore)
  assert.equal(shortCircuited.exitCode, 124)
  assert.equal(shortCircuited.stderr, 'Native execution budget exhausted')

  // Pre-exhausted spentMs on a fresh lane also short-circuits.
  phases.spentMs.slow = policy.effectiveMs.slow
  const slowExhausted = await phases.run('slow', 'bin-slow', [], dir)
  assert.equal(slowExhausted.exitCode, 124)
  assert.equal(slowExhausted.timedOut, true)
})

test('NativePhases.run uses default performance.now when ctx.now is omitted and marks timeout when spent exceeds budget', async t => {
  const dir = makeTempDir(t)
  const policy = resolveCoverageBudgets({ today: '2026-01-01' })
  let clock = 0
  const { ctx } = makeContext(dir, {
    budgetPolicy: policy,
    spentMs: { fast: policy.effectiveMs.fast - 10 },
    now: () => {
      clock += 50
      return clock
    },
    runner: async () => ({
      exitCode: 0,
      stdout: 'test result: ok. 1 passed; 0 failed',
      stderr: '',
    }),
  })
  const phases = new NativePhases(ctx)
  const overrun = await phases.run('fast', 'bin-overrun', [], dir)
  assert.equal(overrun.exitCode, 124)
  assert.equal(overrun.timedOut, true)

  // Without ctx.now, performance.now() is used.
  const { ctx: defaultClockCtx } = makeContext(dir, {
    budgetPolicy: policy,
    now: undefined,
  })
  const defaultClockPhases = new NativePhases(defaultClockCtx)
  const res = await defaultClockPhases.run(
    'prepare',
    'cargo',
    ['--version'],
    dir,
  )
  assert.equal(res.exitCode, 0)
  assert.ok(defaultClockPhases.timing.preparationWallMs >= 0)
})

test('parseCoverageEnv parses valid assignments and rejects malformed or incomplete env output', () => {
  const parsed = parseCoverageEnv(
    [
      '',
      'export RUSTFLAGS="-C instrument-coverage \\"quoted\\" \\\\slash \\$lit \\`tick\\`";',
      '',
      "LLVM_PROFILE_FILE='/tmp/prof-%p-%m.profraw'",
      'CARGO_INCREMENTAL=0',
      '',
    ].join('\r\n'),
  )
  assert.equal(
    parsed['RUSTFLAGS'],
    '-C instrument-coverage "quoted" \\slash $lit `tick`',
  )
  assert.equal(parsed['LLVM_PROFILE_FILE'], '/tmp/prof-%p-%m.profraw')
  assert.equal(parsed['CARGO_INCREMENTAL'], '0')

  const wrapperParsed = parseCoverageEnv(
    '__CARGO_LLVM_COV_RUSTC_WRAPPER_RUSTFLAGS="-C instrument-coverage"\nLLVM_PROFILE_FILE=/tmp/a.profraw\n',
  )
  assert.equal(
    wrapperParsed['__CARGO_LLVM_COV_RUSTC_WRAPPER_RUSTFLAGS'],
    '-C instrument-coverage',
  )

  assert.throws(() => parseCoverageEnv('not an assignment'), {
    message: 'Unsupported cargo llvm-cov show-env assignment',
  })
  assert.throws(() => parseCoverageEnv('RUSTFLAGS="$HOME/foo"'), {
    message: 'Unresolved expansion in coverage environment',
  })
  assert.throws(() => parseCoverageEnv('RUSTFLAGS="`uname`"'), {
    message: 'Unresolved expansion in coverage environment',
  })
  assert.throws(() => parseCoverageEnv("RUSTFLAGS='bad'quote'"), {
    message: 'Unsupported coverage environment quoting',
  })
  assert.throws(() => parseCoverageEnv('RUSTFLAGS=has space'), {
    message: 'Unsupported coverage environment value',
  })
  assert.throws(() => parseCoverageEnv('RUSTFLAGS="-C instrument-coverage"'), {
    message: 'Coverage environment is incomplete',
  })
  assert.throws(() => parseCoverageEnv('LLVM_PROFILE_FILE=/tmp/a.profraw'), {
    message: 'Coverage environment is incomplete',
  })
})

test('jsonLines parses newline-delimited JSON and skips blank lines', () => {
  assert.deepEqual(jsonLines('\n{"a":1}\r\n\r\n{"b":"two"}\n'), [
    { a: 1 },
    { b: 'two' },
  ])
  assert.deepEqual(jsonLines(''), [])
})
