import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CoverRunnerId } from '../../../../.vowen/scripts/cover/runner.mts'
import type {
  LaneTiming,
  SuiteBudget,
} from '../../../../.vowen/scripts/cover/lane-budget.mts'
import type { SuiteResult } from '../../../../.vowen/scripts/cover/run.mts'
import type { CoveragePartition } from '../../../../.vowen/scripts/cover/shard/partitions.mts'

const TEST_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-execution-'))
const COVERAGE_DIR = path.join(TEST_ROOT, 'coverage')
const SCRATCH_DIR = path.join(TEST_ROOT, 'scratch')
const SCRATCH_VITEST_DIR = path.join(SCRATCH_DIR, 'vitest')
const CHILDREN_RAW_DIR = path.join(SCRATCH_DIR, 'children-raw')
const FINAL_MAIN_PATH = path.join(COVERAGE_DIR, 'coverage-final.main.json')
const FINAL_ISOLATED_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.isolated.json',
)
const FINAL_CHILDREN_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.children.json',
)

const EXECUTION_URL = pathToFileURL(
  path.resolve('.vowen/scripts/cover/execution.mts'),
).href

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface CoverageCmdCall {
  command: string
  args: string[]
  config: Record<string, unknown>
}

interface ExecMockState {
  coverageCmdCalls: CoverageCmdCall[]
  coverageCmdImpl: (
    command: string,
    args: string[],
    config: Record<string, unknown>,
  ) => Promise<SuiteResult>
  coverageShape: {
    include: string[]
    exclude: string[]
    ignoreClassMethods: string[]
  }
  convertChildCalls: Array<Record<string, unknown>>
  convertChildReport: Record<string, unknown>
  createBudgetCalls: Array<{ root: string; budgetMs: number }>
  createBudgetImpl: (root: string, budgetMs: number) => SuiteBudget
  debugLogs: Array<{ ns: string; msg: string }>
  emptyShardPartitions: CoveragePartition[] | undefined
  launcherCalls: Array<{ args: string[]; cwd: string }>
  launcherImpl: (
    args: string[],
    cwd: string,
  ) => { command: string; args: string[] }
  loggerErrors: string[]
  phases: string[]
  readFileThrowOnceFor: string | undefined
  runInstrumentedLanesCalls: Array<Record<string, unknown>>
  runInstrumentedLanesImpl:
    | ((opts: Record<string, unknown>) => Promise<{
        lanes: LaneTiming[]
        main: SuiteResult
        isolated: SuiteResult | undefined
      }>)
    | undefined
  scriptArgs: string[]
  setCoverageScope: (scope: 'fast' | 'mid' | 'slow' | undefined) => void
  spawnCalls: SpawnCall[]
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number | null; stdout?: unknown; stderr?: unknown }>
  spawnSyncCalls: SpawnCall[]
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null }
  statThrowOnceFor: string | undefined
  throwOnGlobSync: boolean
  timingOutputs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverExecutionMocks')

const mockState: ExecMockState = {
  coverageCmdCalls: [],
  coverageCmdImpl: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  coverageShape: {
    include: ['src/**/*.mts'],
    exclude: ['**/*.test.mts'],
    ignoreClassMethods: [],
  },
  convertChildCalls: [],
  convertChildReport: { 'src/a.mts': { path: 'src/a.mts' } },
  createBudgetCalls: [],
  createBudgetImpl: (_root, budgetMs) =>
    ({
      used: { fast: 10 },
      totalMs: budgetMs,
      capacity: undefined,
      remainingRunMs: () => budgetMs,
    }) as unknown as SuiteBudget,
  debugLogs: [],
  emptyShardPartitions: undefined,
  launcherCalls: [],
  launcherImpl: args => ({ command: 'mock-bin', args }),
  loggerErrors: [],
  phases: [],
  readFileThrowOnceFor: undefined,
  runInstrumentedLanesCalls: [],
  runInstrumentedLanesImpl: undefined,
  scriptArgs: [],
  setCoverageScope: () => {},
  spawnCalls: [],
  spawnImpl: async () => ({ code: 0, stdout: '', stderr: '' }),
  spawnSyncCalls: [],
  spawnSyncImpl: () => ({ status: 0 }),
  statThrowOnceFor: undefined,
  throwOnGlobSync: false,
  timingOutputs: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:exec-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(TEST_ROOT)}
          export const COVERAGE_DIR = ${JSON.stringify(COVERAGE_DIR)}
          export const COVERAGE_SCRATCH_DIR = ${JSON.stringify(SCRATCH_DIR)}
          export const COVERAGE_SCRATCH_VITEST_DIR = ${JSON.stringify(SCRATCH_VITEST_DIR)}
          export const COVERAGE_CHILDREN_RAW_DIR = ${JSON.stringify(CHILDREN_RAW_DIR)}
          export const COVERAGE_FINAL_MAIN_PATH = ${JSON.stringify(FINAL_MAIN_PATH)}
          export const COVERAGE_FINAL_ISOLATED_PATH = ${JSON.stringify(FINAL_ISOLATED_PATH)}
          export const COVERAGE_FINAL_CHILDREN_PATH = ${JSON.stringify(FINAL_CHILDREN_PATH)}
        `,
      }
    }
    if (url === 'mock:exec-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          export * from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function globSync(patterns, options) {
            if (state.throwOnGlobSync) {
              throw new Error('glob failed')
            }
            return realFs.globSync(patterns, options)
          }
          export function readFileSync(filePath, options) {
            if (state.readFileThrowOnceFor && String(filePath).endsWith(state.readFileThrowOnceFor)) {
              state.readFileThrowOnceFor = undefined
              throw new Error('transient read error')
            }
            return realFs.readFileSync(filePath, options)
          }
          export function statSync(filePath, options) {
            if (state.statThrowOnceFor && String(filePath).endsWith(state.statThrowOnceFor)) {
              state.statThrowOnceFor = undefined
              throw new Error('transient stat error')
            }
            return realFs.statSync(filePath, options)
          }
        `,
      }
    }
    if (url === 'mock:exec-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              error(msg) {
                state.loggerErrors.push(String(msg))
              },
              warn() {},
              log() {},
            }
          }
        `,
      }
    }
    if (url === 'mock:exec-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export async function runCoverageCommand(command, args, config) {
            state.coverageCmdCalls.push({ command, args, config })
            return await state.coverageCmdImpl(command, args, config)
          }
        `,
      }
    }
    if (url === 'mock:exec-launcher') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function resolveCoverageLauncher(args, cwd) {
            state.launcherCalls.push({ args, cwd })
            return state.launcherImpl(args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:exec-lane-budget') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function createSuiteBudget(root, budgetMs) {
            state.createBudgetCalls.push({ root, budgetMs })
            return state.createBudgetImpl(root, budgetMs)
          }
          export async function runInstrumentedLanes(opts) {
            state.runInstrumentedLanesCalls.push(opts)
            if (state.runInstrumentedLanesImpl) {
              return await state.runInstrumentedLanesImpl(opts)
            }
            return {
              lanes: [],
              main: { exitCode: 0, stdout: '', stderr: '' },
              isolated: undefined,
            }
          }
        `,
      }
    }
    if (url === 'mock:exec-scope') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export let COVERAGE_SCOPE = undefined
          state.setCoverageScope = value => {
            COVERAGE_SCOPE = value
          }
        `,
      }
    }
    if (url === 'mock:exec-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function debugNs(ns, msg) {
            state.debugLogs.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:exec-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export async function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return await state.spawnImpl(command, args, options)
          }
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:exec-phases') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export async function measureCoveragePhase(name, fn) {
            state.phases.push(name)
            return await fn()
          }
          export function reportCoverageSuiteTiming(output) {
            state.timingOutputs.push(output)
          }
        `,
      }
    }
    if (url === 'mock:exec-vitest-cov-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function resolveCoverageConfig() {
            return state.coverageShape
          }
        `,
      }
    }
    if (url === 'mock:exec-partitions') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export function readCoverageShardEmptyPartitions() {
            return state.emptyShardPartitions
          }
        `,
      }
    }
    if (url === 'mock:exec-coverage-children') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverExecutionMocks')]
          export async function convertChildCoverage(config) {
            state.convertChildCalls.push(config)
            return state.convertChildReport
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === EXECUTION_URL) {
      const map: Record<string, string> = {
        'node:fs': 'mock:exec-fs',
        '../paths.mts': 'mock:exec-paths',
        '../process/script-output.mts': 'mock:exec-script-output',
        './command.mts': 'mock:exec-command',
        './launcher.mts': 'mock:exec-launcher',
        './lane-budget.mts': 'mock:exec-lane-budget',
        './scope.mts': 'mock:exec-scope',
        './debug.mts': 'mock:exec-debug',
        '../process/child-process.mts': 'mock:exec-child-process',
        './phases.mts': 'mock:exec-phases',
        '../../../.config/vitest.coverage.vowen.config.mts':
          'mock:exec-vitest-cov-config',
        './shard/partitions.mts': 'mock:exec-partitions',
        '../util/coverage-children.mts': 'mock:exec-coverage-children',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  IncompleteChildCaptureError,
  buildChildrenCoverageReport,
  buildWithSourceMaps,
  captureEnvSnapshot,
  collectChurnNotes,
  collectLiveActorNotes,
  combineCoverageSuiteResults,
  countCoverableFiles,
  countRawV8Profiles,
  drainChildFragments,
  executeTestSuites,
  isChurnAttributableFailure,
  isCompleteJsonFragment,
  isConversionEmptyDespiteProfiles,
  pnpmDirChurned,
  reexecWithHeapHeadroom,
  resolveRunPlan,
  runQuietCommand,
  shouldRetryForChurn,
  shouldRetryForEmptyConversion,
  waitForPnpmQuiescence,
} = await import('../../../../.vowen/scripts/cover/execution.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEST_ROOT, { recursive: true, force: true })
})

function resetState(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(TEST_ROOT, { recursive: true, force: true })
    mkdirSync(TEST_ROOT, { recursive: true })
  })
  rmSync(TEST_ROOT, { recursive: true, force: true })
  mkdirSync(TEST_ROOT, { recursive: true })

  mockState.coverageCmdCalls.length = 0
  mockState.coverageCmdImpl = async () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
  mockState.coverageShape = {
    include: ['src/**/*.mts'],
    exclude: ['**/*.test.mts'],
    ignoreClassMethods: [],
  }
  mockState.convertChildCalls.length = 0
  mockState.convertChildReport = { 'src/a.mts': { path: 'src/a.mts' } }
  mockState.createBudgetCalls.length = 0
  mockState.createBudgetImpl = (_root, budgetMs) =>
    ({
      used: { fast: 10 },
      totalMs: budgetMs,
      capacity: undefined,
      remainingRunMs: () => budgetMs,
    }) as unknown as SuiteBudget
  mockState.debugLogs.length = 0
  mockState.emptyShardPartitions = undefined
  mockState.launcherCalls.length = 0
  mockState.launcherImpl = args => ({ command: 'mock-bin', args })
  mockState.loggerErrors.length = 0
  mockState.phases.length = 0
  mockState.readFileThrowOnceFor = undefined
  mockState.runInstrumentedLanesCalls.length = 0
  mockState.runInstrumentedLanesImpl = undefined
  mockState.scriptArgs = []
  mockState.setCoverageScope(undefined)
  mockState.spawnCalls.length = 0
  mockState.spawnImpl = async () => ({ code: 0, stdout: '', stderr: '' })
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncImpl = () => ({ status: 0 })
  mockState.statThrowOnceFor = undefined
  mockState.throwOnGlobSync = false
  mockState.timingOutputs.length = 0
}

function withEnv(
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

test('runQuietCommand delegates to spawn or runCoverageCommand and handles errors', async t => {
  resetState(t)

  // Plain spawn path with explicit env (without PATH) and nullish result fields
  mockState.spawnImpl = async () => ({
    code: null,
    stdout: undefined,
    stderr: undefined,
  })
  const plainRes = await runQuietCommand(['exec', 'vitest'], {
    cwd: TEST_ROOT,
    env: { CUSTOM: '1' },
  })
  assert.deepEqual(plainRes, { exitCode: 0, stdout: '', stderr: '' })
  assert.equal(mockState.spawnCalls.length, 1)
  const spawnEnv = mockState.spawnCalls[0]!.options['env'] as NodeJS.ProcessEnv
  assert.equal(spawnEnv['CUSTOM'], '1')
  assert.equal(
    spawnEnv['PATH'],
    `${path.dirname(process.execPath)}${path.delimiter}${path.join(TEST_ROOT, 'node_modules', '.bin')}`,
  )

  // Spawn path defaulting to process.env and returning non-zero code + output
  mockState.spawnImpl = async () => ({
    code: 2,
    stdout: 'out',
    stderr: 'err',
  })
  const nonZeroRes = await runQuietCommand(['run', 'test'], {
    cwd: TEST_ROOT,
  })
  assert.deepEqual(nonZeroRes, { exitCode: 2, stdout: 'out', stderr: 'err' })

  // Timeout / measure path calls runCoverageCommand
  mockState.coverageCmdImpl = async () => ({
    exitCode: 0,
    stdout: 'measured',
    stderr: '',
  })
  const timedRes = await runQuietCommand(['exec', 'vitest'], {
    cwd: TEST_ROOT,
    env: { PATH: '/usr/bin' },
    timeoutMs: 500,
  })
  assert.equal(timedRes.stdout, 'measured')
  assert.equal(mockState.coverageCmdCalls.length, 1)
  assert.equal(mockState.coverageCmdCalls[0]!.config['timeoutMs'], 500)

  const measuredRes = await runQuietCommand(['exec', 'vitest'], {
    cwd: TEST_ROOT,
    measure: true,
  })
  assert.equal(measuredRes.stdout, 'measured')
  assert.equal(mockState.coverageCmdCalls.length, 2)

  // Error catch path: error with stdout/stderr, error with message only, empty throw
  mockState.spawnImpl = async () => {
    const err = new Error('boom') as Error & {
      stdout?: string
      stderr?: string
    }
    err.stdout = 'partial out'
    err.stderr = 'partial err'
    throw err
  }
  assert.deepEqual(await runQuietCommand(['a'], { cwd: TEST_ROOT }), {
    exitCode: 1,
    stdout: 'partial out',
    stderr: 'partial err',
  })

  mockState.spawnImpl = async () => {
    throw new Error('only message')
  }
  assert.deepEqual(await runQuietCommand(['b'], { cwd: TEST_ROOT }), {
    exitCode: 1,
    stdout: '',
    stderr: 'only message',
  })

  mockState.spawnImpl = async () => {
    throw {}
  }
  assert.deepEqual(await runQuietCommand(['c'], { cwd: TEST_ROOT }), {
    exitCode: 1,
    stdout: '',
    stderr: '',
  })
})

test('executeTestSuites cleans stale reports, persists scratch reports, and handles missing reports', async t => {
  resetState(t)

  // Seed stale files in scratch and coverage dirs
  mkdirSync(SCRATCH_VITEST_DIR, { recursive: true })
  writeFileSync(path.join(SCRATCH_VITEST_DIR, 'stale.txt'), 'old')
  mkdirSync(COVERAGE_DIR, { recursive: true })
  writeFileSync(path.join(COVERAGE_DIR, 'coverage-final.json'), '{}')
  writeFileSync(path.join(COVERAGE_DIR, 'coverage-final.main.json'), '{}')
  writeFileSync(path.join(COVERAGE_DIR, 'coverage-summary.json'), '{}')
  writeFileSync(path.join(COVERAGE_DIR, 'keep-me.json'), '{}')

  let runCount = 0
  mockState.coverageCmdImpl = async () => {
    runCount += 1
    mkdirSync(SCRATCH_VITEST_DIR, { recursive: true })
    writeFileSync(
      path.join(SCRATCH_VITEST_DIR, 'coverage-final.json'),
      JSON.stringify({ run: runCount }),
    )
    return {
      exitCode: 0,
      stdout: `suite-${runCount}`,
      stderr: '',
    }
  }

  const res = await executeTestSuites(['main'], ['isolated'], {
    budgetMs: 5000,
    measure: true,
  })
  assert.equal(res.combined.exitCode, 0)
  assert.equal(res.mainResult.stdout, 'suite-1')
  assert.equal(res.isolatedResult?.stdout, 'suite-2')
  assert.deepEqual(mockState.phases, ['vitest shared', 'vitest isolated'])
  assert.deepEqual(mockState.timingOutputs, ['suite-1', 'suite-2'])
  assert.equal(readFileSync(FINAL_MAIN_PATH, 'utf8'), '{"run":1}')
  assert.equal(readFileSync(FINAL_ISOLATED_PATH, 'utf8'), '{"run":2}')
  assert.equal(readdirSync(COVERAGE_DIR).includes('coverage-final.json'), false)
  assert.equal(
    readdirSync(COVERAGE_DIR).includes('coverage-summary.json'),
    false,
  )
  assert.equal(readdirSync(COVERAGE_DIR).includes('keep-me.json'), true)

  // Missing scratch final on exitCode 0 -> sets exitCode = 1; missing on exitCode 2 -> keeps 2
  mockState.spawnImpl = async () => ({
    code: 0,
    stdout: 'no-report',
    stderr: '',
  })
  const missingMain = await executeTestSuites(['main'], undefined)
  assert.equal(missingMain.mainResult.exitCode, 1)
  assert.match(missingMain.mainResult.stderr, /Coverage report missing/)
  assert.equal(missingMain.isolatedResult, undefined)

  // mainResult.timedOut skips isolatedArgs and preserves non-zero exitCode when scratch report is absent
  mockState.coverageCmdImpl = async () => ({
    exitCode: 2,
    stdout: 'timed-out',
    stderr: 'deadline',
    timedOut: true,
  })
  const timedOutRes = await executeTestSuites(['main'], ['isolated'], {
    budgetMs: 1000,
  })
  assert.equal(timedOutRes.mainResult.exitCode, 2)
  assert.equal(timedOutRes.isolatedResult, undefined)
  assert.equal(timedOutRes.combined.timedOut, true)
})

test('executeTestSuites with lanes drives createSuiteBudget, runInstrumentedLanes, scope, shards, and budget report', async t => {
  resetState(t)

  // Branch 1: no suiteBudget, no capacity, no budgetMs, COVERAGE_SCOPE undefined, no shard env
  withEnv(t, { VOWEN_COVER_SHARD_REPORT_DIR: undefined })
  mockState.setCoverageScope(undefined)
  mockState.emptyShardPartitions = [{ lane: 'fast', suite: 'isolated' }]
  mockState.runInstrumentedLanesImpl = async opts => {
    const runFn = opts['run'] as (
      args: string[],
      lane: string,
      timeoutMs: number,
      suite: string,
    ) => Promise<SuiteResult>
    const onTimingsUpdated = opts['onTimingsUpdated'] as (
      lanes: LaneTiming[],
    ) => void

    const r = await runFn(['exec', 'vitest'], 'fast', 2000, 'main')
    assert.equal(r.exitCode, 0)
    onTimingsUpdated([
      {
        lane: 'fast',
        budgetMs: 2000,
        wallMs: 10,
        status: 'passed',
        tests: { passed: 1, failed: 0, total: 1 },
        artifacts: [],
      },
    ])
    return {
      lanes: [
        {
          lane: 'fast',
          budgetMs: 2000,
          wallMs: 12,
          status: 'passed',
          tests: { passed: 1, failed: 0, total: 1 },
          artifacts: [],
        },
      ],
      main: { exitCode: 0, stdout: 'm', stderr: '' },
      isolated: { exitCode: 0, stdout: 'i', stderr: '' },
    }
  }

  const res1 = await executeTestSuites(['main'], ['iso'], {
    allowFilteredEmptySuites: true,
    lanes: ['fast'],
  })
  assert.equal(res1.combined.exitCode, 0)
  assert.equal(mockState.createBudgetCalls.length, 1)
  assert.equal(mockState.coverageCmdCalls[0]!.config['timeoutMs'], 2000)
  const env1 = mockState.coverageCmdCalls[0]!.config['env'] as NodeJS.ProcessEnv
  assert.equal(env1['VOWEN_LANE'], 'fast')
  assert.equal(env1['VOWEN_COVER_SHARD_SUITE'], undefined)
  assert.equal(env1['VOWEN_COVER_LANE'], undefined)

  const report1 = JSON.parse(
    readFileSync(path.join(COVERAGE_DIR, 'test-budget-report.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report1['scope'], 'full')
  assert.equal(report1['suiteWallMs'], 10)
  assert.equal(report1['aggregateThresholdsEvaluated'], true)
  assert.equal(report1['nativeCoverageEvaluated'], true)

  // Branch 2: explicit suiteBudget with capacity, COVERAGE_SCOPE set, shard report dir set
  withEnv(t, { VOWEN_COVER_SHARD_REPORT_DIR: '/tmp/shards' })
  mockState.setCoverageScope('mid')
  const customBudgetWithCap = {
    used: { mid: 25 },
    totalMs: 4000,
    capacity: { refresh: async () => ({}), budget: () => ({}) },
    remainingRunMs: () => 750,
  } as unknown as SuiteBudget

  mockState.runInstrumentedLanesImpl = async opts => {
    const runFn = opts['run'] as (
      args: string[],
      lane: string,
      timeoutMs: number,
      suite: string,
    ) => Promise<SuiteResult>
    await runFn(['exec', 'vitest'], 'mid', 2000, 'isolated')
    return {
      lanes: [],
      main: { exitCode: 0, stdout: '', stderr: '' },
      isolated: undefined,
    }
  }
  await executeTestSuites(['main'], undefined, {
    lanes: ['mid'],
    suiteBudget: customBudgetWithCap,
  })
  assert.equal(mockState.coverageCmdCalls[1]!.config['timeoutMs'], 750)
  const env2 = mockState.coverageCmdCalls[1]!.config['env'] as NodeJS.ProcessEnv
  assert.equal(env2['VOWEN_COVER_SHARD_SUITE'], 'isolated')
  assert.equal(env2['VOWEN_COVER_LANE'], 'mid')
  const report2 = JSON.parse(
    readFileSync(path.join(COVERAGE_DIR, 'test-budget-report.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(report2['scope'], 'mid')
  assert.equal(report2['aggregateThresholdsEvaluated'], false)

  // Branch 3: explicit suiteBudget without capacity AND budgetMs defined (deadline branch)
  const customBudgetNoCap = {
    used: {},
    totalMs: 3000,
    capacity: undefined,
    remainingRunMs: () => 3000,
  } as unknown as SuiteBudget
  mockState.runInstrumentedLanesImpl = async opts => {
    const runFn = opts['run'] as (
      args: string[],
      lane: string,
      timeoutMs: number,
      suite: string,
    ) => Promise<SuiteResult>
    await runFn(['exec', 'vitest'], 'slow', 5000, 'main')
    return {
      lanes: [],
      main: { exitCode: 0, stdout: '', stderr: '' },
      isolated: undefined,
    }
  }
  await executeTestSuites(['main'], undefined, {
    budgetMs: 400,
    lanes: ['slow'],
    suiteBudget: customBudgetNoCap,
  })
  const clampedTimeout = mockState.coverageCmdCalls[2]!.config[
    'timeoutMs'
  ] as number
  assert.ok(clampedTimeout >= 0 && clampedTimeout <= 400)
})

test('combineCoverageSuiteResults merges exit codes, timedOut, stdout, and stderr', () => {
  assert.deepEqual(
    combineCoverageSuiteResults(
      { exitCode: 2, stdout: 'm', stderr: 'me' },
      { exitCode: 3, stdout: 'i', stderr: 'ie', timedOut: true },
    ),
    { exitCode: 2, stdout: 'mi', stderr: 'meie', timedOut: true },
  )
  assert.deepEqual(
    combineCoverageSuiteResults(
      { exitCode: 0, stdout: 'm', stderr: 'me', timedOut: true },
      undefined,
    ),
    { exitCode: 0, stdout: 'm', stderr: 'me', timedOut: true },
  )
  assert.deepEqual(
    combineCoverageSuiteResults(
      { exitCode: 0, stdout: 'a', stderr: 'b' },
      { exitCode: 4, stdout: 'c', stderr: 'd' },
    ),
    { exitCode: 4, stdout: 'ac', stderr: 'bd' },
  )
})

test('captureEnvSnapshot, collectLiveActorNotes, collectChurnNotes, and pnpmDirChurned track churn', t => {
  resetState(t)

  // Missing lockfile, missing .pnpm, missing active-edits dir
  const snap0 = captureEnvSnapshot()
  assert.equal(snap0.lockfileMtimeMs, 0)
  assert.equal(snap0.pnpmDirMtimeMs, 0)
  assert.deepEqual(collectLiveActorNotes(60_000), [])
  assert.deepEqual(collectChurnNotes(snap0), [])
  assert.equal(pnpmDirChurned(snap0, snap0), false)

  // Populate lockfile and .pnpm dir
  const lockfile = path.join(TEST_ROOT, 'pnpm-lock.yaml')
  const pnpmDir = path.join(TEST_ROOT, 'node_modules', '.pnpm')
  writeFileSync(lockfile, 'lockfileVersion: 9\n')
  mkdirSync(pnpmDir, { recursive: true })
  const t1 = new Date(Date.now() - 10_000)
  utimesSync(lockfile, t1, t1)
  utimesSync(pnpmDir, t1, t1)

  const snap1 = captureEnvSnapshot()
  assert.ok(snap1.lockfileMtimeMs > 0)
  assert.ok(snap1.pnpmDirMtimeMs > 0)

  // Mutate lockfile, .pnpm dir, and active-edits ledger
  const t2 = new Date(Date.now() - 1000)
  utimesSync(lockfile, t2, t2)
  utimesSync(pnpmDir, t2, t2)
  const ledgerDir = path.join(
    TEST_ROOT,
    '.cache',
    'vowen',
    'socket-active-edits',
  )
  mkdirSync(ledgerDir, { recursive: true })
  writeFileSync(path.join(ledgerDir, 'ignore.txt'), 'not json')
  writeFileSync(path.join(ledgerDir, 'corrupt.json'), '{bad json')
  writeFileSync(
    path.join(ledgerDir, 'stale.json'),
    JSON.stringify({ actorId: 'stale-actor', updatedAt: 1 }),
  )
  writeFileSync(
    path.join(ledgerDir, 'fresh.json'),
    JSON.stringify({
      actorId: 'abcdefgh1234',
      updatedAt: Date.now() - 500,
      paths: {
        [path.join(TEST_ROOT, 'src/a.mts')]: 1,
        '/outside/repo/b.mts': 1,
      },
    }),
  )

  const notes = collectChurnNotes({ ...snap1, startedAt: Date.now() - 5000 })
  assert.equal(notes.length, 3)
  assert.match(notes[0]!, /pnpm-lock\.yaml CHANGED/)
  assert.match(notes[1]!, /node_modules\/\.pnpm CHANGED/)
  assert.match(notes[2]!, /live during the run: actor abcdefgh/)
  assert.match(notes[2]!, /\(1 path\(s\) in this repo\)/)

  // Missing optional fields inside fresh ledger entry (updatedAt / paths omitted)
  writeFileSync(
    path.join(ledgerDir, 'minimal.json'),
    JSON.stringify({ actorId: 'min123' }),
  )
  const allNotes = collectLiveActorNotes(Date.now() + 10_000)
  assert.equal(allNotes.length, 3)
  assert.equal(pnpmDirChurned(snap1, captureEnvSnapshot()), true)
})

test('countRawV8Profiles and countCoverableFiles handle defaults, ignores, and errors', t => {
  resetState(t)

  // Default dirs when omitted
  mkdirSync(CHILDREN_RAW_DIR, { recursive: true })
  mkdirSync(path.join(SCRATCH_VITEST_DIR, '.tmp'), { recursive: true })
  writeFileSync(path.join(CHILDREN_RAW_DIR, 'a.json'), '{}')
  writeFileSync(path.join(CHILDREN_RAW_DIR, 'ignore.txt'), 'x')
  writeFileSync(path.join(SCRATCH_VITEST_DIR, '.tmp', 'b.json'), '{}')
  assert.equal(countRawV8Profiles(), 2)

  // Explicit dirs including missing dir
  assert.equal(
    countRawV8Profiles([
      CHILDREN_RAW_DIR,
      path.join(TEST_ROOT, 'does-not-exist'),
    ]),
    1,
  )

  // countCoverableFiles
  assert.equal(countCoverableFiles(TEST_ROOT, []), 0)
  assert.equal(countCoverableFiles(TEST_ROOT, ['!src/**']), 0)

  mkdirSync(path.join(TEST_ROOT, 'src', 'sub'), { recursive: true })
  mkdirSync(path.join(TEST_ROOT, 'src', 'node_modules', 'pkg'), {
    recursive: true,
  })
  writeFileSync(path.join(TEST_ROOT, 'src', 'a.mts'), '')
  writeFileSync(path.join(TEST_ROOT, 'src', 'sub', 'ignored.mts'), '')
  writeFileSync(
    path.join(TEST_ROOT, 'src', 'node_modules', 'pkg', 'dep.mts'),
    '',
  )

  assert.equal(
    countCoverableFiles(TEST_ROOT, ['src/**/*.mts', '!**/ignored.mts']),
    1,
  )

  // globSync error path falls back to 1
  mockState.throwOnGlobSync = true
  assert.equal(countCoverableFiles(TEST_ROOT, ['src/**/*.mts']), 1)
})

test('pure conversion and churn retry predicates cover all branches', () => {
  assert.equal(
    isConversionEmptyDespiteProfiles({
      rawProfileCount: 2,
      coverableFileCount: 1,
      hasMeasurableStatements: false,
    }),
    true,
  )
  assert.equal(
    isConversionEmptyDespiteProfiles({
      rawProfileCount: 0,
      coverableFileCount: 1,
      hasMeasurableStatements: false,
    }),
    false,
  )
  assert.equal(
    isConversionEmptyDespiteProfiles({
      rawProfileCount: 2,
      coverableFileCount: 0,
      hasMeasurableStatements: false,
    }),
    false,
  )
  assert.equal(
    isConversionEmptyDespiteProfiles({
      rawProfileCount: 2,
      coverableFileCount: 1,
      hasMeasurableStatements: true,
    }),
    false,
  )

  assert.equal(
    shouldRetryForEmptyConversion({
      attempt: 1,
      conversionEmpty: true,
      maxAttempts: 2,
    }),
    true,
  )
  assert.equal(
    shouldRetryForEmptyConversion({
      attempt: 2,
      conversionEmpty: true,
      maxAttempts: 2,
    }),
    false,
  )
  assert.equal(
    shouldRetryForEmptyConversion({
      attempt: 1,
      conversionEmpty: false,
      maxAttempts: 2,
    }),
    false,
  )

  assert.equal(
    isChurnAttributableFailure('Error: ENOENT open node_modules/x'),
    true,
  )
  assert.equal(isChurnAttributableFailure('ERR_MODULE_NOT_FOUND'), true)
  assert.equal(isChurnAttributableFailure('ERR_PNPM_FETCH_ERROR'), true)
  assert.equal(isChurnAttributableFailure('Cannot find package foo'), true)
  assert.equal(
    isChurnAttributableFailure('Failed to resolve import "./x"'),
    true,
  )
  assert.equal(isChurnAttributableFailure('AssertionError: 1 !== 2'), false)
  assert.equal(isChurnAttributableFailure(''), false)

  assert.equal(
    shouldRetryForChurn({
      attempt: 1,
      churnedDuringRun: true,
      failed: false,
      failureOutput: 'ERR_MODULE_NOT_FOUND',
      maxAttempts: 3,
    }),
    false,
  )
  assert.equal(
    shouldRetryForChurn({
      attempt: 1,
      churnedDuringRun: false,
      failed: true,
      failureOutput: 'ERR_MODULE_NOT_FOUND',
      maxAttempts: 3,
    }),
    false,
  )
  assert.equal(
    shouldRetryForChurn({
      attempt: 1,
      churnedDuringRun: true,
      failed: true,
      failureOutput: 'normal test failure',
      maxAttempts: 3,
    }),
    false,
  )
  assert.equal(
    shouldRetryForChurn({
      attempt: 1,
      churnedDuringRun: true,
      failed: true,
      failureOutput: 'Cannot find module "x"',
      maxAttempts: 3,
    }),
    true,
  )
  assert.equal(
    shouldRetryForChurn({
      attempt: 3,
      churnedDuringRun: true,
      failed: true,
      failureOutput: 'Cannot find module "x"',
      maxAttempts: 3,
    }),
    false,
  )
})

test('waitForPnpmQuiescence settles, resets on mtime changes, caps at maxWaitMs, and works with real deps', async t => {
  resetState(t)

  // Settles after a single mtime bump
  let clock = 0
  let polls = 0
  const settled = await waitForPnpmQuiescence({
    sampleMs: 250,
    quietMs: 500,
    maxWaitMs: 5000,
    deps: {
      now: () => clock,
      pnpmDirMtimeMs: () => {
        polls += 1
        return polls === 2 ? 200 : 100
      },
      sleep: async ms => {
        clock += ms
      },
    },
  })
  assert.equal(settled, true)

  // Exceeds maxWaitMs when mtime never stabilizes
  let busyClock = 0
  let busySeq = 0
  const timedOut = await waitForPnpmQuiescence({
    sampleMs: 100,
    quietMs: 200,
    maxWaitMs: 300,
    deps: {
      now: () => busyClock,
      pnpmDirMtimeMs: () => {
        busySeq += 1
        return busySeq
      },
      sleep: async ms => {
        busyClock += ms
      },
    },
  })
  assert.equal(timedOut, false)

  // Real deps: missing .pnpm dir -> catch returns 0 -> settles quickly
  assert.equal(
    await waitForPnpmQuiescence({ sampleMs: 1, quietMs: 1, maxWaitMs: 200 }),
    true,
  )

  // Real deps: existing .pnpm dir -> statSync succeeds -> settles quickly
  mkdirSync(path.join(TEST_ROOT, 'node_modules', '.pnpm'), { recursive: true })
  assert.equal(
    await waitForPnpmQuiescence({ sampleMs: 1, quietMs: 1, maxWaitMs: 200 }),
    true,
  )
})

test('isCompleteJsonFragment, IncompleteChildCaptureError, and drainChildFragments handle settle, errors, and cap', async () => {
  const err = new IncompleteChildCaptureError('bad capture')
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'IncompleteChildCaptureError')
  assert.equal(err.message, 'bad capture')

  assert.equal(isCompleteJsonFragment(''), false)
  assert.equal(isCompleteJsonFragment('{"broken":'), false)
  assert.equal(isCompleteJsonFragment('{"ok":1}'), true)

  // Recovers after truncated/growing sample and settles
  let clock = 0
  let sample = 0
  const count = await drainChildFragments(
    {
      listFragments: () => ['a.json', ...(sample >= 2 ? ['b.json'] : [])],
      now: () => clock,
      readFragment: name =>
        sample === 0 && name === 'a.json' ? '{"half":' : '{"ok":1}',
      sizeOf: () => 10,
      sleep: async ms => {
        sample += 1
        clock += ms
      },
    },
    { sampleMs: 10, quietSamples: 2, maxWaitMs: 500 },
  )
  assert.equal(count, 2)

  // Cap hit with truncated fragment -> throws
  let tClock = 0
  await assert.rejects(
    () =>
      drainChildFragments(
        {
          listFragments: () => ['a.json'],
          now: () => tClock,
          readFragment: () => '{"half":',
          sizeOf: () => 8,
          sleep: async ms => {
            tClock += ms
          },
        },
        { sampleMs: 10, quietSamples: 2, maxWaitMs: 20 },
      ),
    {
      name: 'IncompleteChildCaptureError',
      message: /truncated fragment\(s\)/,
    },
  )

  // Cap hit while still growing -> throws
  let gClock = 0
  let gSize = 10
  await assert.rejects(
    () =>
      drainChildFragments(
        {
          listFragments: () => ['a.json'],
          now: () => gClock,
          readFragment: () => '{"ok":1}',
          sizeOf: () => {
            gSize += 5
            return gSize
          },
          sleep: async ms => {
            gClock += ms
          },
        },
        { sampleMs: 10, quietSamples: 2, maxWaitMs: 20 },
      ),
    {
      name: 'IncompleteChildCaptureError',
      message: /raw fragment dir still growing/,
    },
  )

  // Cap hit while stable + complete, short of quiet streak -> accepts count
  let sClock = 0
  const accepted = await drainChildFragments(
    {
      listFragments: () => ['a.json', 'b.json'],
      now: () => sClock,
      readFragment: () => '{"ok":1}',
      sizeOf: () => 8,
      sleep: async ms => {
        sClock += ms
      },
    },
    { sampleMs: 10, quietSamples: 5, maxWaitMs: 20 },
  )
  assert.equal(accepted, 2)
})

test('buildChildrenCoverageReport handles absent, empty, transient read/stat failures, and converts fragments', async t => {
  resetState(t)

  // Absent rawDir -> false
  assert.equal(await buildChildrenCoverageReport(), false)

  // Present rawDir with only non-json -> false
  mkdirSync(CHILDREN_RAW_DIR, { recursive: true })
  writeFileSync(path.join(CHILDREN_RAW_DIR, 'note.txt'), 'ignore')
  assert.equal(await buildChildrenCoverageReport(), false)

  // Present rawDir with valid fragment + transient stat/read failure on first poll
  writeFileSync(
    path.join(CHILDREN_RAW_DIR, 'cov-1.json'),
    JSON.stringify({ result: [] }),
  )
  mockState.statThrowOnceFor = 'cov-1.json'
  mockState.readFileThrowOnceFor = 'cov-1.json'

  const merged = await buildChildrenCoverageReport()
  assert.equal(merged, true)
  assert.equal(mockState.convertChildCalls.length, 1)
  assert.equal(
    readFileSync(FINAL_CHILDREN_PATH, 'utf8'),
    JSON.stringify(mockState.convertChildReport),
  )
  assert.equal(readdirSync(SCRATCH_DIR).includes('children-raw'), false)
})

test('buildWithSourceMaps skips when absent and propagates spawn exit status', async t => {
  resetState(t)

  // No build entry -> false
  assert.equal(await buildWithSourceMaps(TEST_ROOT), false)
  assert.equal(mockState.spawnCalls.length, 0)

  // With scripts/build.mts -> code 0 returns false
  mkdirSync(path.join(TEST_ROOT, 'scripts'), { recursive: true })
  writeFileSync(path.join(TEST_ROOT, 'scripts', 'build.mts'), '')
  mockState.spawnImpl = async () => ({ code: 0 })
  assert.equal(await buildWithSourceMaps(TEST_ROOT), false)
  assert.equal(mockState.spawnCalls.length, 1)
  const spawnEnv = mockState.spawnCalls[0]!.options['env'] as NodeJS.ProcessEnv
  assert.equal(spawnEnv['COVERAGE'], 'true')

  // Build fails -> logs error, sets process.exitCode = 1, returns true
  mockState.spawnImpl = async () => ({ code: 1 })
  assert.equal(await buildWithSourceMaps(TEST_ROOT), true)
  assert.deepEqual(mockState.loggerErrors, ['Build with source maps failed'])
  assert.equal(process.exitCode, 1)
})

test('resolveRunPlan resolves configs, suites, passthrough config flags, runners, and errors', t => {
  resetState(t)

  // Repo with no vowen.json and no suites
  mockState.scriptArgs = ['--reporter=dot']
  const emptyPlan = resolveRunPlan(TEST_ROOT)
  assert.equal(emptyPlan.configPath, undefined)
  assert.equal(emptyPlan.runner, 'vitest')
  assert.deepEqual(emptyPlan.configErrors, [])
  assert.deepEqual(emptyPlan.mainVitestArgs, [
    'exec',
    'vitest',
    'run',
    '--coverage',
    '--reporter=dot',
  ])
  assert.equal(emptyPlan.isolatedVitestArgs, undefined)
  assert.deepEqual(emptyPlan.typeCoverageArgs, ['run', 'cover:types'])

  // Repo with vowen.json, shared + isolated configs, and runExclude globs
  mkdirSync(path.join(TEST_ROOT, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(TEST_ROOT, '.config', 'repo', 'vitest.config.mts'),
    '',
  )
  writeFileSync(
    path.join(TEST_ROOT, '.config', 'repo', 'vitest.config.isolated.mts'),
    '',
  )
  writeFileSync(
    path.join(TEST_ROOT, '.config', 'repo', 'vowen.json'),
    JSON.stringify({
      cover: {
        runner: 'vitest',
        suites: {
          shared: { runExclude: ['test/other/**'] },
          isolated: { runExclude: ['test/skip/**'] },
        },
      },
    }),
  )
  mockState.scriptArgs = ['--bail=1']
  const fullPlan = resolveRunPlan(TEST_ROOT)
  assert.equal(fullPlan.runner, 'vitest')
  assert.deepEqual(fullPlan.mainVitestArgs, [
    'exec',
    'vitest',
    'run',
    '--config',
    '.config/repo/vitest.config.mts',
    '--coverage',
    '--exclude',
    'test/other/**',
    '--bail=1',
  ])
  assert.deepEqual(fullPlan.isolatedVitestArgs, [
    'exec',
    'vitest',
    'run',
    '--config',
    '.config/repo/vitest.config.isolated.mts',
    '--coverage',
    '--exclude',
    'test/skip/**',
    '--bail=1',
  ])

  // Explicit --config / -c in passthrough suppresses suite --config
  for (const flag of [
    ['--config', 'custom.mts'],
    ['--config=custom.mts'],
    ['-c', 'custom.mts'],
    ['-c=custom.mts'],
  ]) {
    mockState.scriptArgs = flag
    const overridden = resolveRunPlan(TEST_ROOT)
    assert.deepEqual(overridden.mainVitestArgs, [
      'exec',
      'vitest',
      'run',
      '--coverage',
      '--exclude',
      'test/other/**',
      ...flag,
    ])
  }

  // Invalid runner & invalid threshold keys populate configErrors and fall back to vitest
  writeFileSync(
    path.join(TEST_ROOT, '.config', 'repo', 'vowen.json'),
    JSON.stringify({
      cover: {
        runner: 'invalid-runner',
        thresholds: { line: 99 },
      },
    }),
  )
  mockState.scriptArgs = []
  const errPlan = resolveRunPlan(TEST_ROOT)
  assert.equal(errPlan.runner, 'vitest')
  assert.equal(errPlan.configErrors.length, 2)

  // Valid non-default runner ('bun')
  writeFileSync(
    path.join(TEST_ROOT, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ cover: { runner: 'bun' satisfies CoverRunnerId } }),
  )
  const bunPlan = resolveRunPlan(TEST_ROOT)
  assert.equal(bunPlan.runner, 'bun')
  assert.deepEqual(bunPlan.configErrors, [])
})

test('reexecWithHeapHeadroom skips when elevated or sized and re-execs with clamped heap otherwise', t => {
  resetState(t)

  const origExecArgv = process.execArgv
  t.after(() => {
    Object.defineProperty(process, 'execArgv', {
      configurable: true,
      value: origExecArgv,
    })
  })

  // 1. VOWEN_COVER_HEAP_ELEVATED set -> returns early
  withEnv(t, { VOWEN_COVER_HEAP_ELEVATED: '1', NODE_OPTIONS: undefined })
  reexecWithHeapHeadroom('/entry.mts')
  assert.equal(mockState.spawnSyncCalls.length, 0)

  // 2. process.execArgv has --max-old-space-size -> returns early
  withEnv(t, { VOWEN_COVER_HEAP_ELEVATED: undefined, NODE_OPTIONS: undefined })
  Object.defineProperty(process, 'execArgv', {
    configurable: true,
    value: ['--max-old-space-size=4096'],
  })
  reexecWithHeapHeadroom('/entry.mts')
  assert.equal(mockState.spawnSyncCalls.length, 0)

  // 3. NODE_OPTIONS has --max-old-space-size -> returns early
  Object.defineProperty(process, 'execArgv', {
    configurable: true,
    value: [],
  })
  withEnv(t, { NODE_OPTIONS: '--max-old-space-size=6144' })
  reexecWithHeapHeadroom('/entry.mts')
  assert.equal(mockState.spawnSyncCalls.length, 0)

  // 4. Re-execs with clamped heap values and exits with child status (or 1 when null)
  withEnv(t, { VOWEN_COVER_HEAP_ELEVATED: undefined, NODE_OPTIONS: undefined })
  const exitCodes: number[] = []
  t.mock.method(process, 'exit', ((code?: number) => {
    exitCodes.push(code ?? -1)
  }) as typeof process.exit)

  // Low RAM (2 GB) -> floored at 4096, status 0
  let ramBytes = 2048 * 1024 * 1024
  t.mock.method(os, 'totalmem', () => ramBytes)
  mockState.spawnSyncImpl = () => ({ status: 0 })
  reexecWithHeapHeadroom('/entry.mts')

  // Mid RAM (8 GB) -> 75% = 6144, status null -> exits with 1
  ramBytes = 8192 * 1024 * 1024
  mockState.spawnSyncImpl = () => ({ status: null })
  reexecWithHeapHeadroom('/entry.mts')

  // High RAM (32 GB) -> capped at 8192
  ramBytes = 32_768 * 1024 * 1024
  mockState.spawnSyncImpl = () => ({ status: 3 })
  reexecWithHeapHeadroom('/entry.mts')

  assert.deepEqual(exitCodes, [0, 1, 3])
  assert.equal(mockState.spawnSyncCalls.length, 3)
  assert.equal(
    mockState.spawnSyncCalls[0]!.args[0],
    '--max-old-space-size=4096',
  )
  assert.equal(
    mockState.spawnSyncCalls[1]!.args[0],
    '--max-old-space-size=6144',
  )
  assert.equal(
    mockState.spawnSyncCalls[2]!.args[0],
    '--max-old-space-size=8192',
  )
  const reexecEnv = mockState.spawnSyncCalls[0]!.options[
    'env'
  ] as NodeJS.ProcessEnv
  assert.equal(reexecEnv['VOWEN_COVER_HEAP_ELEVATED'], '1')
})
