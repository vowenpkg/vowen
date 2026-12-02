import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import test from 'node:test'

import type { CoverageAllowanceUpdate } from '../../../../.vowen/scripts/cover/allowance.mts'
import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type { RunPlan } from '../../../../.vowen/scripts/cover/execution.mts'
import type { TestSuitesResult } from '../../../../.vowen/scripts/cover/run.mts'

interface GitCall {
  args: readonly string[]
  cwd: string | undefined
}

interface ExecuteCall {
  mainArgs: string[]
  isolatedArgs: string[] | undefined
  options: Record<string, unknown>
}

interface AllowanceCall {
  update: CoverageAllowanceUpdate
  beforeWrite: (() => void) | undefined
}

interface MeasureMockState {
  gitCalls: GitCall[]
  gitHandler: (args: readonly string[]) => {
    status: number | null
    stdout: string
  }
  executeCalls: ExecuteCall[]
  executeHandler: (
    mainArgs: string[],
    isolatedArgs: string[] | undefined,
    options: Record<string, unknown>,
  ) => Promise<TestSuitesResult>
  allowanceCalls: AllowanceCall[]
  allowanceHandler: (
    update: CoverageAllowanceUpdate,
    options: { beforeWrite?: (() => void) | undefined },
  ) => Promise<void>
  infoMessages: string[]
}

const VALID_SHA = 'a'.repeat(40)

const MOCK_KEY = Symbol.for('vowen.test.coverMeasureMocks')
const mockState: MeasureMockState = {
  gitCalls: [],
  gitHandler: () => ({ status: 0, stdout: VALID_SHA }),
  executeCalls: [],
  executeHandler: async () => ({
    combined: { exitCode: 0, stdout: '', stderr: '' },
    mainResult: { exitCode: 0, stdout: '', stderr: '' },
    isolatedResult: undefined,
  }),
  allowanceCalls: [],
  allowanceHandler: async (_update, options) => {
    options.beforeWrite?.()
  },
  infoMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:measure-execution') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverMeasureMocks')]
          export async function executeTestSuites(mainArgs, isolatedArgs, options = {}) {
            state.executeCalls.push({ mainArgs, isolatedArgs, options })
            return state.executeHandler(mainArgs, isolatedArgs, options)
          }
        `,
      }
    }
    if (url === 'mock:measure-allowance') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverMeasureMocks')]
          export async function writeCoverageAllowance(update, options = {}) {
            state.allowanceCalls.push({ update, beforeWrite: options.beforeWrite })
            return state.allowanceHandler(update, options)
          }
        `,
      }
    }
    if (url === 'mock:measure-git-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverMeasureMocks')]
          export function runGit(args, options = {}) {
            state.gitCalls.push({ args, cwd: options.cwd })
            return state.gitHandler(args)
          }
        `,
      }
    }
    if (url === 'mock:measure-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverMeasureMocks')]
          export function getScriptLogger() {
            return {
              info(message) { state.infoMessages.push(message) },
              log(message) { state.infoMessages.push(message) },
              warn(message) { state.infoMessages.push(message) },
              error(message) { state.infoMessages.push(message) },
              fail(message) { state.infoMessages.push(message) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/measure.mts')) {
      const map: Record<string, string> = {
        './execution.mts': 'mock:measure-execution',
        './allowance.mts': 'mock:measure-allowance',
        '../../../packages/ai/catalog/hooks/vowen/_shared/git/runner.mts':
          'mock:measure-git-runner',
        '../process/script-output.mts': 'mock:measure-script-output',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { measureCoverageLane } =
  await import('../../../../.vowen/scripts/cover/measure.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function createPlan(overrides: Partial<RunPlan> = {}): RunPlan {
  return {
    configPath: undefined,
    coverConfig: {},
    isolatedVitestArgs: undefined,
    mainVitestArgs: ['vitest', 'run'],
    passthroughArgs: [],
    configErrors: [],
    runner: 'vitest',
    typeCoverageArgs: [],
    ...overrides,
  }
}

function reportPathFromArgs(args: readonly string[]): string {
  const flag = args.find(arg => arg.startsWith('--outputFile.json='))
  assert.ok(flag, 'expected --outputFile.json flag in vitest args')
  return flag.slice('--outputFile.json='.length)
}

function writeVitestReport(
  reportPath: string,
  counts: {
    files?: number
    total?: number
    passed?: number
    failed?: number
    skipped?: number
    todo?: number
  } = {},
): void {
  const files = counts.files ?? 1
  const payload = {
    numTotalTests: counts.total ?? 2,
    numPassedTests: counts.passed ?? 2,
    numFailedTests: counts.failed ?? 0,
    numPendingTests: counts.skipped ?? 0,
    numTodoTests: counts.todo ?? 0,
    testResults: Array.from({ length: files }, (_, idx) => ({
      name: `suite-${idx}.test.ts`,
    })),
  }
  writeFileSync(reportPath, `${JSON.stringify(payload)}\n`, 'utf8')
}

function setupTestEnv(
  t: test.TestContext,
  nowValues: number[] = [1000, 2500],
): { outputDir: string; stdoutLines: string[] } {
  const outputDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-'))
  t.after(() => rmSync(outputDir, { recursive: true, force: true }))

  mockState.gitCalls.length = 0
  mockState.executeCalls.length = 0
  mockState.allowanceCalls.length = 0
  mockState.infoMessages.length = 0
  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: `${VALID_SHA}\n` }
    }
    if (args[0] === 'diff') {
      return { status: 0, stdout: 'diff --git a/x b/x\n' }
    }
    if (args[0] === 'ls-files') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }
  mockState.allowanceHandler = async (_update, options) => {
    options.beforeWrite?.()
  }

  let tick = 0
  t.mock.method(performance, 'now', () => {
    const idx = Math.min(tick, nowValues.length - 1)
    tick += 1
    return nowValues[idx]!
  })

  return { outputDir, stdoutLines: mockState.infoMessages }
}

function setEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const prev = new Map<string, string | undefined>()
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k])
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
  t.after(() => {
    for (const [k, v] of prev) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
  })
}

test('measureCoverageLane succeeds across main + isolated tiers and restores env', async t => {
  const { outputDir, stdoutLines } = setupTestEnv(t, [100, 1100])
  setEnv(t, { VOWEN_COVER_MEASURE_EVENTS: '/prior/events.jsonl' })

  // Pre-populate stale files so strictDeleteSync exercises cleanup.
  writeFileSync(path.join(outputDir, 'tests.main.json'), '{}')
  writeFileSync(path.join(outputDir, 'tests.isolated.json'), '{}')
  writeFileSync(path.join(outputDir, 'phase-events.jsonl'), '')

  let seenMeasureEnv: string | undefined
  mockState.executeHandler = async (mainArgs, isolatedArgs) => {
    seenMeasureEnv = process.env['VOWEN_COVER_MEASURE_EVENTS']
    writeVitestReport(reportPathFromArgs(mainArgs), {
      files: 2,
      total: 5,
      passed: 4,
      skipped: 1,
      todo: 0,
    })
    assert.ok(isolatedArgs)
    writeVitestReport(reportPathFromArgs(isolatedArgs), {
      files: 1,
      total: 3,
      passed: 2,
      skipped: 0,
      todo: 1,
    })
    return {
      combined: { exitCode: 0, stdout: 'c', stderr: '' },
      mainResult: { exitCode: 0, stdout: 'main-out ', stderr: 'main-err' },
      isolatedResult: { exitCode: 0, stdout: 'iso-out ', stderr: 'iso-err' },
    }
  }

  const exitCode = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan({
      mainVitestArgs: ['vitest', 'run', '--project=main'],
      isolatedVitestArgs: ['vitest', 'run', '--project=isolated'],
    }),
    outputDir,
    budgetMs: 10_000,
  })

  assert.equal(exitCode, 0)
  assert.equal(seenMeasureEnv, path.join(outputDir, 'phase-events.jsonl'))
  assert.equal(process.env['VOWEN_COVER_MEASURE_EVENTS'], '/prior/events.jsonl')
  assert.equal(
    readFileSync(path.join(outputDir, 'suite.main.log'), 'utf8'),
    'main-out main-err',
  )
  assert.equal(
    readFileSync(path.join(outputDir, 'suite.isolated.log'), 'utf8'),
    'iso-out iso-err',
  )

  const report = JSON.parse(
    readFileSync(path.join(outputDir, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report['head'], VALID_SHA)
  assert.equal(report['durationMs'], 1000)
  assert.equal(report['overrunMs'], 0)
  assert.equal(report['complete'], true)
  assert.equal(report['exitCode'], 0)
  assert.deepEqual(report['tests'], {
    total: 8,
    passed: 6,
    failed: 0,
    skipped: 1,
    todo: 1,
  })
  assert.match(stdoutLines.join(''), /durationMs=1000\.0 budgetMs=10000/)
})

test('measureCoverageLane handles invalid reports, non-zero suites, overruns, missing head, and thrown execution', async t => {
  const { outputDir } = setupTestEnv(t, [100, 12_100])
  setEnv(t, { VOWEN_COVER_MEASURE_EVENTS: undefined })

  // Case 1: invalid JSON array, missing head (git throws), overrun > 0, no isolated suite.
  mockState.gitHandler = () => {
    throw new Error('git broken')
  }
  mockState.executeHandler = async mainArgs => {
    writeFileSync(reportPathFromArgs(mainArgs), '[]\n', 'utf8')
    return {
      combined: { exitCode: 1, stdout: '', stderr: '' },
      mainResult: { exitCode: 1, stdout: 'fail', stderr: '' },
      isolatedResult: undefined,
    }
  }

  let code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir,
    budgetMs: 10_000,
  })
  assert.equal(code, 1)
  assert.equal(process.env['VOWEN_COVER_MEASURE_EVENTS'], undefined)
  assert.equal(existsSync(path.join(outputDir, 'suite.isolated.log')), false)
  let report = JSON.parse(
    readFileSync(path.join(outputDir, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report['head'], 'unavailable')
  assert.equal(report['complete'], false)
  assert.equal(report['overrunMs'], 2000)

  // Case 2: report missing testResults array, and executeTestSuites throws.
  const out2 = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-2-'))
  t.after(() => rmSync(out2, { recursive: true, force: true }))
  mockState.gitHandler = () => ({ status: 0, stdout: 'not-a-sha' })
  mockState.executeHandler = async mainArgs => {
    writeFileSync(reportPathFromArgs(mainArgs), '{"numTotalTests":1}', 'utf8')
    throw new Error('runner crashed')
  }
  code = await measureCoverageLane({
    lane: 'mid',
    plan: createPlan(),
    outputDir: out2,
    budgetMs: 30_000,
  })
  assert.equal(code, 1)
  assert.equal(existsSync(path.join(out2, 'suite.main.log')), false)
  report = JSON.parse(
    readFileSync(path.join(out2, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report['executionError'], 'runner crashed')
  assert.equal(report['complete'], false)

  // Case 3: invalid counter in report (caught by readMeasurementTier) and failed test count.
  const out3 = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-3-'))
  t.after(() => rmSync(out3, { recursive: true, force: true }))
  mockState.gitHandler = () => ({ status: 0, stdout: VALID_SHA })
  mockState.executeHandler = async mainArgs => {
    writeFileSync(
      reportPathFromArgs(mainArgs),
      JSON.stringify({
        numTotalTests: -1,
        numPassedTests: 0,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        testResults: [{}],
      }),
      'utf8',
    )
    return {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
    }
  }
  code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: out3,
    budgetMs: 50_000,
  })
  assert.equal(code, 1)

  // Case 4: valid report with failed tests > 0 -> exitCode 1 despite combined.exitCode === 0.
  const out4 = mkdtempSync(path.join(os.tmpdir(), 'vowen-measure-4-'))
  t.after(() => rmSync(out4, { recursive: true, force: true }))
  mockState.executeHandler = async mainArgs => {
    writeVitestReport(reportPathFromArgs(mainArgs), {
      files: 1,
      total: 2,
      passed: 1,
      failed: 1,
    })
    return {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
    }
  }
  code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: out4,
    budgetMs: 50_000,
  })
  assert.equal(code, 1)
})

test('measureCoverageLane autoBudget rejects modified execution and dirty git state', async t => {
  const { outputDir } = setupTestEnv(t)

  await assert.rejects(
    () =>
      measureCoverageLane({
        lane: 'fast',
        plan: createPlan({ passthroughArgs: ['foo.test.ts'] }),
        outputDir,
        budgetMs: 10_000,
        autoBudget: true,
      }),
    { message: /cannot use modified execution/ },
  )

  await assert.rejects(
    () =>
      measureCoverageLane({
        lane: 'fast',
        plan: createPlan(),
        outputDir,
        budgetMs: 10_000,
        autoBudget: true,
        capacityMultiplier: 2,
      }),
    { message: /cannot use modified execution/ },
  )

  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: VALID_SHA }
    }
    if (args[0] === 'diff') {
      return { status: 1, stdout: '' }
    }
    return { status: 0, stdout: '' }
  }
  await assert.rejects(
    () =>
      measureCoverageLane({
        lane: 'fast',
        plan: createPlan(),
        outputDir,
        budgetMs: 10_000,
        autoBudget: true,
      }),
    { message: /Where: Git diff\./ },
  )

  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: VALID_SHA }
    }
    if (args[0] === 'diff') {
      return { status: 0, stdout: '' }
    }
    return { status: 0, stdout: 'untracked.ts\0' }
  }
  await assert.rejects(
    () =>
      measureCoverageLane({
        lane: 'fast',
        plan: createPlan(),
        outputDir,
        budgetMs: 10_000,
        autoBudget: true,
      }),
    { message: /Where: Git untracked files\./ },
  )
})

test('measureCoverageLane autoBudget writes allowance with and without policy/GITHUB_RUN_ID', async t => {
  // Run 1: duration <= baseMs (remove: true), default laneBudgetMs, local runId.
  const { outputDir: dir1 } = setupTestEnv(t, [100, 5100])
  setEnv(t, { GITHUB_RUN_ID: undefined })
  mockState.executeHandler = async mainArgs => {
    writeVitestReport(reportPathFromArgs(mainArgs), {
      files: 1,
      total: 2,
      passed: 2,
    })
    return {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
    }
  }

  let verified = false
  let code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: dir1,
    budgetMs: 10_000,
    autoBudget: true,
    expires: 'never',
    verifyBaseline: async () => {
      verified = true
    },
  })
  assert.equal(code, 0)
  assert.equal(verified, true)
  assert.equal(mockState.allowanceCalls.length, 1)
  assert.equal(mockState.allowanceCalls[0]!.update.remove, true)
  assert.equal(mockState.allowanceCalls[0]!.update.maxMs, 10_000)
  assert.equal(mockState.allowanceCalls[0]!.update.expires, 'never')
  assert.equal(mockState.allowanceCalls[0]!.update.runId, `local:${VALID_SHA}`)

  // Run 2: duration > budgetPolicy.baseMs (remove: false), with GITHUB_RUN_ID and overrun ignored.
  const { outputDir: dir2 } = setupTestEnv(t, [100, 15_100])
  setEnv(t, { GITHUB_RUN_ID: 'run-42' })
  const policy: CoverageBudgetPolicy = {
    baseMs: { fast: 8000, mid: 30_000, slow: 60_000 },
    effectiveMs: { fast: 12_000, mid: 30_000, slow: 60_000 },
    allowances: {
      fast: {
        maxMs: 12_000,
        reason: 'existing',
        created: '2026-01-01',
        expires: 'never',
      },
    },
  }
  code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: dir2,
    budgetMs: 12_000,
    budgetPolicy: policy,
    autoBudget: true,
  })
  assert.equal(code, 0)
  assert.equal(mockState.allowanceCalls.length, 1)
  const update2 = mockState.allowanceCalls[0]!.update
  assert.equal(update2.remove, false)
  assert.equal(update2.measuredMs, 15_000)
  assert.equal(update2.maxMs, Math.ceil(15_000 * 1.05))
  assert.equal(update2.runId, 'run-42')
})

test('measureCoverageLane autoBudget handles nonpositive duration, source drift, and allowance write failure', async t => {
  // Nonpositive duration
  const { outputDir: dir1 } = setupTestEnv(t, [500, 500])
  mockState.executeHandler = async mainArgs => {
    writeVitestReport(reportPathFromArgs(mainArgs), {
      files: 1,
      total: 1,
      passed: 1,
    })
    return {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
    }
  }
  let code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: dir1,
    budgetMs: 10_000,
    autoBudget: true,
  })
  assert.equal(code, 1)
  let report = JSON.parse(
    readFileSync(path.join(dir1, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.match(String(report['executionError']), /duration is invalid/)

  // Source changed during execution (HEAD drifted)
  const { outputDir: dir2 } = setupTestEnv(t, [100, 1100])
  let revCalls = 0
  mockState.gitHandler = args => {
    if (args[0] === 'rev-parse') {
      revCalls += 1
      return {
        status: 0,
        stdout: revCalls === 1 ? VALID_SHA : 'b'.repeat(40),
      }
    }
    return { status: 0, stdout: '' }
  }
  code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: dir2,
    budgetMs: 10_000,
    autoBudget: true,
  })
  assert.equal(code, 1)
  report = JSON.parse(
    readFileSync(path.join(dir2, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.match(String(report['executionError']), /source changed/)

  // Allowance persistence throws -> baseline removed and exitCode updated to 1
  const { outputDir: dir3 } = setupTestEnv(t, [100, 1100])
  mockState.allowanceHandler = async () => {
    throw new Error('write failed')
  }
  code = await measureCoverageLane({
    lane: 'fast',
    plan: createPlan(),
    outputDir: dir3,
    budgetMs: 10_000,
    autoBudget: true,
  })
  assert.equal(code, 1)
  report = JSON.parse(
    readFileSync(path.join(dir3, 'measurement.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report['executionError'], 'write failed')
  assert.equal(report['exitCode'], 1)
  assert.equal('baseline' in report, false)
})
