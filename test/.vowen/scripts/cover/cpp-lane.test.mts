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
import { describe, it } from 'node:test'

import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import {
  CPP_LANE_DELEGATE,
  appliesTo,
  cppLane,
  parseCppPlan,
  run,
} from '../../../../.vowen/scripts/cover/cpp-lane.mts'
import type { CppCoveragePlan } from '../../../../.vowen/scripts/cover/cpp-lane.mts'
import type {
  LaneCommandRunner,
  LaneLogger,
  LaneRunContext,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'

function createFixture(t: { after: (fn: () => void) => void }) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-cpp-lane-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repoRoot = path.join(base, 'repo')
  const scratchDir = path.join(base, 'scratch')
  const detailDir = path.join(base, 'detail')
  mkdirSync(repoRoot, { recursive: true })
  return { base, repoRoot, scratchDir, detailDir }
}

function writeRepoFile(root: string, rel: string, content = ''): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function createLogger() {
  const errors: string[] = []
  const warnings: string[] = []
  const logs: string[] = []
  const logger: LaneLogger = {
    error: m => errors.push(m),
    warn: m => warnings.push(m),
    log: m => logs.push(m),
  }
  return { logger, errors, warnings, logs }
}

const TEST_BUDGET_POLICY: CoverageBudgetPolicy = {
  baseMs: { fast: 60_000, mid: 120_000, slow: 300_000 },
  effectiveMs: { fast: 60_000, mid: 120_000, slow: 300_000 },
  allowances: {},
}

function sampleLcovFor(filePath: string, hit = 4, total = 5): string {
  return [
    'TN:',
    `SF:${filePath}`,
    `LF:${total}`,
    `LH:${hit}`,
    'end_of_record',
    '',
  ].join('\n')
}

function makePlan(
  repoRoot: string,
  overrides: Partial<CppCoveragePlan> = {},
): CppCoveragePlan {
  return {
    version: 1,
    executors: [
      {
        command: '/usr/bin/ctest',
        args: ['--output-on-failure'],
        cwd: path.join(repoRoot, 'native/cpp'),
        lane: 'fast',
        env: { LLVM_PROFILE_FILE: 'default.profraw' },
      },
    ],
    reports: [
      {
        root: 'native/cpp',
        path: path.join(repoRoot, 'build/cpp.lcov'),
      },
    ],
    ...overrides,
  }
}

describe('cpp-lane', () => {
  it('exposes cppLane contract metadata and appliesTo reads cpp capability', () => {
    assert.equal(cppLane.id, 'cpp')
    assert.equal(cppLane.capability, 'cpp')
    assert.equal(cppLane.appliesTo, appliesTo)
    assert.equal(cppLane.run, run)

    assert.deepEqual(appliesTo({ capabilities: { cpp: ['native/cpp'] } }), [
      'native/cpp',
    ])
    assert.deepEqual(appliesTo({ capabilities: { cpp: [] } }), [])
    assert.equal(appliesTo({ capabilities: { go: ['.'] } }), undefined)
    assert.equal(appliesTo(null), undefined)
  })

  it('parseCppPlan validates manifest shape, executors, and root coverage', t => {
    const { repoRoot } = createFixture(t)
    const roots = ['native/cpp']

    const valid = makePlan(repoRoot)
    assert.deepEqual(parseCppPlan(JSON.stringify(valid), roots), valid)

    const noEnv = makePlan(repoRoot, {
      executors: [
        {
          command: '/usr/bin/ctest',
          args: [],
          cwd: repoRoot,
          lane: 'mid',
        },
      ],
    })
    assert.deepEqual(parseCppPlan(JSON.stringify(noEnv), roots), noEnv)

    assert.throws(
      () => parseCppPlan(JSON.stringify({ ...valid, version: 2 }), roots),
      /requires phase manifest version 1/,
    )
    assert.throws(
      () => parseCppPlan(JSON.stringify({ ...valid, executors: [] }), roots),
      /requires phase manifest version 1/,
    )
    assert.throws(
      () => parseCppPlan(JSON.stringify({ ...valid, reports: null }), roots),
      /requires phase manifest version 1/,
    )

    const badExecutors: unknown[] = [
      { command: '', args: [], cwd: repoRoot, lane: 'fast' },
      { command: 123, args: [], cwd: repoRoot, lane: 'fast' },
      { command: 'ctest', args: 'bad', cwd: repoRoot, lane: 'fast' },
      { command: 'ctest', args: [1], cwd: repoRoot, lane: 'fast' },
      { command: 'ctest', args: [], cwd: 'relative/dir', lane: 'fast' },
      { command: 'ctest', args: [], cwd: repoRoot, lane: 'turbo' },
      { command: 'ctest', args: [], cwd: repoRoot, lane: 'fast', env: null },
      {
        command: 'ctest',
        args: [],
        cwd: repoRoot,
        lane: 'fast',
        env: { BAD: 123 },
      },
    ]
    for (const badExec of badExecutors) {
      assert.throws(
        () =>
          parseCppPlan(
            JSON.stringify({ ...valid, executors: [badExec] }),
            roots,
          ),
        /Invalid C\+\+ instrumented executor/,
      )
    }

    assert.throws(
      () =>
        parseCppPlan(
          JSON.stringify({
            ...valid,
            reports: [],
          }),
          roots,
        ),
      /does not cover every declared root exactly once/,
    )
    assert.throws(
      () =>
        parseCppPlan(
          JSON.stringify({
            ...valid,
            reports: [
              { root: 'native/cpp', path: path.join(repoRoot, 'a.lcov') },
              { root: 'native/cpp', path: path.join(repoRoot, 'b.lcov') },
            ],
          }),
          ['native/cpp', 'native/other'],
        ),
      /does not cover every declared root exactly once/,
    )

    assert.throws(
      () =>
        parseCppPlan(
          JSON.stringify({
            ...valid,
            reports: [
              { root: 'native/wrong', path: path.join(repoRoot, 'a.lcov') },
            ],
          }),
          roots,
        ),
      /Invalid C\+\+ coverage report path or root/,
    )
    assert.throws(
      () =>
        parseCppPlan(
          JSON.stringify({
            ...valid,
            reports: [{ root: 'native/cpp', path: 'relative/a.lcov' }],
          }),
          roots,
        ),
      /Invalid C\+\+ coverage report path or root/,
    )
  })

  it('fails when delegate script is missing or declared roots do not exist', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    const { logger, errors } = createLogger()
    const runner: LaneCommandRunner = async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
    })

    const missingDelegateResult = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['native/cpp'],
      repoRoot,
      runner,
      scratchDir,
    })

    assert.equal(missingDelegateResult.exitCode, 1)
    assert.equal(missingDelegateResult.measured, false)
    assert.match(
      missingDelegateResult.skippedReason ?? '',
      /Required C\+\+ coverage phase delegate is missing/,
    )
    assert.equal(errors.length, 1)

    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    const noRootsResult = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['packages/*'],
      repoRoot,
      runner,
      scratchDir,
    })

    assert.equal(noRootsResult.exitCode, 1)
    assert.match(
      noRootsResult.skippedReason ?? '',
      /Declared C\+\+ roots do not exist/,
    )
  })

  it('fails when prepare phase fails or omits the manifest file', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    const { logger } = createLogger()

    const ctxBase: Omit<LaneRunContext, 'runner'> = {
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['native/cpp'],
      repoRoot,
      scratchDir,
    }

    const prepareErrStderr = await run({
      ...ctxBase,
      runner: async () => ({
        exitCode: 2,
        stdout: '',
        stderr: 'cmake configure failed',
      }),
    })
    assert.equal(prepareErrStderr.exitCode, 1)
    assert.match(prepareErrStderr.skippedReason ?? '', /cmake configure failed/)

    const prepareErrDefault = await run({
      ...ctxBase,
      runner: async () => ({
        exitCode: 2,
        stdout: '',
        stderr: '',
      }),
    })
    assert.equal(prepareErrDefault.exitCode, 1)
    assert.match(
      prepareErrDefault.skippedReason ?? '',
      /C\+\+ instrumented preparation failed/,
    )

    const missingManifest = await run({
      ...ctxBase,
      runner: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
      }),
    })
    assert.equal(missingManifest.exitCode, 1)
    assert.match(
      missingManifest.skippedReason ?? '',
      /does not implement the version 1 phase manifest/,
    )
  })

  it('marks lane notApplicable when speedLane filters out all executors', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    const manifestPath = path.join(scratchDir, 'cpp-plan.json')
    const plan = makePlan(repoRoot)
    const { logger } = createLogger()
    const calls: string[] = []

    const result = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['native/cpp'],
      repoRoot,
      scratchDir,
      speedLane: 'slow',
      runner: async (_cmd, args) => {
        calls.push(args.join(' '))
        if (args.includes('prepare')) {
          writeFileSync(manifestPath, JSON.stringify(plan), 'utf8')
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })

    assert.equal(calls.length, 1)
    assert.equal(result.exitCode, 0)
    assert.equal(result.measured, false)
    assert.equal(
      result.skippedReason,
      'No C++ executors in the selected speed lane',
    )
  })

  it('runs prepare, selected executors, and report phase to produce combined lcov', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    writeRepoFile(repoRoot, 'native/cpp/main.cpp', 'int main() { return 0; }\n')
    const manifestPath = path.join(scratchDir, 'cpp-plan.json')
    const reportPath = path.join(repoRoot, 'build/cpp.lcov')
    const plan = makePlan(repoRoot, {
      reports: [{ root: 'native/cpp', path: reportPath }],
    })
    const { logger, errors } = createLogger()
    let nowMs = 100

    const result = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      now: () => {
        nowMs += 10
        return nowMs
      },
      paths: ['native/cpp'],
      repoRoot,
      scratchDir,
      speedLane: 'fast',
      runner: async (cmd, args) => {
        if (args.includes('prepare')) {
          writeFileSync(manifestPath, JSON.stringify(plan), 'utf8')
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (cmd === '/usr/bin/ctest') {
          return {
            exitCode: 0,
            stdout: '100% tests passed, 0 tests failed out of 4\n',
            stderr: '',
          }
        }
        if (args.includes('report')) {
          writeRepoFile(
            repoRoot,
            'build/cpp.lcov',
            sampleLcovFor('native/cpp/main.cpp', 8, 10),
          )
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        throw new Error('Unexpected command: ' + cmd)
      },
    })

    assert.deepEqual(errors, [])
    assert.equal(result.exitCode, 0)
    assert.equal(result.measured, true)
    assert.equal(result.skippedReason, undefined)
    assert.deepEqual(result.summary, {
      covered: 8,
      total: 10,
      pct: '80.00',
    })
    assert.equal(result.detailPath, path.join(detailDir, 'cpp.lcov'))
    assert.equal(existsSync(result.detailPath!), true)
    assert.match(
      readFileSync(path.join(detailDir, 'cpp-root-0.lcov'), 'utf8'),
      /native\/cpp\/main\.cpp/,
    )
    assert.equal(result.timing?.roots.length, 1)
    assert.equal(result.timing?.roots[0]?.total, 10)
    assert.equal(result.timing?.executions[0]?.tests?.passed, 4)
  })

  it('fails when report file is missing or yields zero root lines', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    const manifestPath = path.join(scratchDir, 'cpp-plan.json')
    const plan = makePlan(repoRoot)
    const { logger } = createLogger()

    const result = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['native/cpp'],
      repoRoot,
      scratchDir,
      runner: async (cmd, args) => {
        if (args.includes('prepare')) {
          writeFileSync(manifestPath, JSON.stringify(plan), 'utf8')
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (cmd === '/usr/bin/ctest') {
          return {
            exitCode: 0,
            stdout: '0 tests failed out of 2\n',
            stderr: '',
          }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })

    assert.equal(result.exitCode, 1)
    assert.equal(result.measured, false)
    assert.equal(result.timing?.roots[0]?.total, 0)
    assert.equal(readFileSync(result.detailPath!, 'utf8'), '')
  })

  it('propagates executor failure when executor produces no test counts', async t => {
    const { repoRoot, scratchDir, detailDir } = createFixture(t)
    writeRepoFile(repoRoot, CPP_LANE_DELEGATE, '// delegate\n')
    writeRepoFile(repoRoot, 'native/cpp/main.cpp', 'int main() { return 0; }\n')
    const manifestPath = path.join(scratchDir, 'cpp-plan.json')
    const plan = makePlan(repoRoot)
    const { logger } = createLogger()

    const result = await run({
      budgetPolicy: TEST_BUDGET_POLICY,
      detailDir,
      logger,
      paths: ['native/cpp'],
      repoRoot,
      scratchDir,
      runner: async (cmd, args) => {
        if (args.includes('prepare')) {
          writeFileSync(manifestPath, JSON.stringify(plan), 'utf8')
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (cmd === '/usr/bin/ctest') {
          return { exitCode: 0, stdout: 'no ctest summary', stderr: '' }
        }
        writeRepoFile(
          repoRoot,
          'build/cpp.lcov',
          sampleLcovFor('native/cpp/main.cpp', 3, 5),
        )
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })

    assert.equal(result.exitCode, 1)
    assert.equal(result.measured, true)
  })
})
