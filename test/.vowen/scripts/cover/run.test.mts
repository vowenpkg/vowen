import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LoggerCall {
  level: 'log' | 'warn' | 'error' | 'group' | 'groupEnd'
  message?: string | undefined
}

interface MockSuiteResult {
  timedOut?: boolean | undefined
  exitCode: number
  stdout: string
  stderr: string
}

interface MockTestSuitesResult {
  combined: MockSuiteResult
  isolatedResult: MockSuiteResult | undefined
  mainResult: MockSuiteResult
}

interface MockAggregateCoverage {
  coveredLines: number
  totalLines: number
  totalStatements: number
  files: Record<string, unknown>
}

interface MockBudgetPolicy {
  baseMs: Record<'fast' | 'mid' | 'slow', number>
  effectiveMs: Record<'fast' | 'mid' | 'slow', number>
  allowances: Record<string, unknown>
}

interface MockPlan {
  configErrors: string[]
  configPath?: string | undefined
  coverConfig: {
    thresholds?: Record<string, number> | undefined
    groupThresholds?: Record<string, Record<string, number>> | undefined
    cumulativeCoverageThreshold?: number | undefined
  }
  isolatedVitestArgs: string[] | undefined
  mainVitestArgs: string[]
  passthroughArgs: string[]
  runner: 'vitest' | 'bun'
  typeCoverageArgs: string[]
}

interface RunMockState {
  setCoverageScope: (scope: 'fast' | 'mid' | 'slow' | undefined) => void
  scriptArgs: string[]
  loggerCalls: LoggerCall[]
  parsedOptions: {
    'code-only'?: boolean | undefined
    'type-only'?: boolean | undefined
    measure?: boolean | undefined
    summary?: boolean | undefined
    maxMs?: number | undefined
    expires?: string | undefined
    autoBudget?: boolean | undefined
  }
  coverageBaselineLaneCalls: Array<{ values: unknown; scope: unknown }>
  capacityRefreshError: Error | undefined
  capacityRefreshCalls: Array<readonly string[] | undefined>
  capacityMultiplier: number
  capacityBudgetCalls: number[]
  budgetPolicy: MockBudgetPolicy
  readBudgetsCalls: Array<{ root: string; options: unknown }>
  readBudgetsError: Error | undefined
  coverBudgetMsValue: number
  coverageRunBudgetMsValue: number | undefined
  suiteBudgetTotalMs: number
  suiteBudgetOriginalTotalMs: number
  suiteBudgetRemainingQueue: number[]
  suiteBudgetRefreshCalls: Array<readonly string[]>
  strictDeleteCalls: Array<{ target: string; options: unknown }>
  debugCalls: Array<{ ns: string; msg: string }>
  ensurePinnedNodeCalls: number
  reportHeaderCalls: number
  reportSuccessCalls: number
  isCoverageAgentValue: boolean
  thresholdFailures: string[]
  checkThresholdsCalls: Array<{ aggregate: unknown; thresholds: unknown }>
  groupFailures: string[]
  groupThresholdCalls: Array<{
    rootPath: string
    files: unknown
    groupThresholds: unknown
  }>
  cumulativeFailure: string | undefined
  cumulativeCalls: Array<{ cumulative: unknown; options: unknown }>
  nativeResult: { exitCode: number; cumulative: Record<string, unknown> }
  nativeCalls: Array<{ aggregate: unknown; options: unknown }>
  displayCalls: Array<{
    mainOutput: string
    combinedOutput: string
    aggregateCoverage: unknown
    config: unknown
  }>
  suiteFailureLinesMap: Record<string, string[]>
  budgetOverrunResult: boolean
  configuredBudgetMsValue: number
  parsedTypePercent: number | undefined
  buildWithSourceMapsResult: boolean
  runPlan: MockPlan
  liveActors: string[]
  liveActorsCalls: number[]
  envSnapshotCounter: number
  churnNotes: string[]
  churnNotesCalls: unknown[]
  pnpmChurnedResults: boolean[]
  rawProfileCounts: number[]
  coverableFileCount: number
  coverageIncludeConfig: string[] | undefined
  conversionEmptyResult: boolean
  retryForChurnResults: boolean[]
  retryForEmptyResults: boolean[]
  quiescenceCalls: Array<{ maxWaitMs: number }>
  suiteResultsQueue: MockTestSuitesResult[]
  executeSuitesCalls: Array<{
    mainArgs: string[]
    isolatedArgs: string[] | undefined
    options: unknown
  }>
  quietCommandQueue: MockSuiteResult[]
  quietCommandCalls: Array<{ args: string[]; config: unknown }>
  convertChildrenError: Error | undefined
  convertChildrenResult: boolean
  mergeCoverageError: Error | undefined
  mergeCoverageResult: MockAggregateCoverage | undefined
  mergeCoverageCalls: Array<{
    expectedTiers: string[] | undefined
    logger: unknown
    rootPath: string
  }>
  typeCoverageRecordResult: { exitCode: number; percent: number | undefined }
  typeCoverageRecordCalls: unknown[]
  bunLaneInvokeRunner: boolean
  bunLaneResult: {
    aggregate: MockAggregateCoverage | undefined
    exitCode: number
    lanes: unknown[]
    notApplicable?: boolean | undefined
    wallMs: number
  }
  bunLaneCalls: unknown[]
  measureLaneResult: number
  measureLaneCalls: unknown[]
  reexecCalls: string[]
  assertDepsCalls: string[]
  registerActiveRunCalls: number
  unregisterActiveRunCalls: number
  readmeBadgeFormResult: string | undefined
  makeCoverageBadgeResult: number
  makeCoverageBadgeCalls: Array<{ repoRoot: string }>
  phaseTimings: Array<{ name: string; wallMs: number }>
  phaseStartCalls: string[]
  phaseEndCalls: string[]
  runMainCalls: Array<{ fn: () => Promise<void>; meta: unknown }>
  runMainAsyncCalls: Array<() => Promise<void>>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-run-test-'))
const REPO_ROOT_FIXTURE = path.join(tempRoot, 'repo')
const COVERAGE_DIR_FIXTURE = path.join(REPO_ROOT_FIXTURE, 'coverage')
const SCRATCH_DIR_FIXTURE = path.join(tempRoot, 'scratch', 'run-1')
const SUMMARY_PATH_FIXTURE = path.join(
  COVERAGE_DIR_FIXTURE,
  'coverage-summary.json',
)
mkdirSync(COVERAGE_DIR_FIXTURE, { recursive: true })
mkdirSync(SCRATCH_DIR_FIXTURE, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.coverRunMocks')

function defaultPlan(): MockPlan {
  return {
    configErrors: [],
    configPath: path.join(REPO_ROOT_FIXTURE, '.config/repo/vowen.json'),
    coverConfig: {
      thresholds: { lines: 90 },
      groupThresholds: { core: { lines: 90 } },
      cumulativeCoverageThreshold: 80,
    },
    isolatedVitestArgs: ['run', '--isolated'],
    mainVitestArgs: ['run', '--main'],
    passthroughArgs: [],
    runner: 'vitest',
    typeCoverageArgs: ['type-coverage'],
  }
}

function defaultBudgetPolicy(): MockBudgetPolicy {
  return {
    baseMs: { fast: 1000, mid: 2000, slow: 3000 },
    effectiveMs: { fast: 1000, mid: 2000, slow: 3000 },
    allowances: {},
  }
}

const mockState: RunMockState = {
  setCoverageScope: () => {},
  scriptArgs: [],
  loggerCalls: [],
  parsedOptions: {},
  coverageBaselineLaneCalls: [],
  capacityRefreshError: undefined,
  capacityRefreshCalls: [],
  capacityMultiplier: 1,
  capacityBudgetCalls: [],
  budgetPolicy: defaultBudgetPolicy(),
  readBudgetsCalls: [],
  readBudgetsError: undefined,
  coverBudgetMsValue: 60_000,
  coverageRunBudgetMsValue: undefined,
  suiteBudgetTotalMs: 60_000,
  suiteBudgetOriginalTotalMs: 60_000,
  suiteBudgetRemainingQueue: [30_000],
  suiteBudgetRefreshCalls: [],
  strictDeleteCalls: [],
  debugCalls: [],
  ensurePinnedNodeCalls: 0,
  reportHeaderCalls: 0,
  reportSuccessCalls: 0,
  isCoverageAgentValue: false,
  thresholdFailures: [],
  checkThresholdsCalls: [],
  groupFailures: [],
  groupThresholdCalls: [],
  cumulativeFailure: undefined,
  cumulativeCalls: [],
  nativeResult: { exitCode: 0, cumulative: { covered: 10, total: 10 } },
  nativeCalls: [],
  displayCalls: [],
  suiteFailureLinesMap: {},
  budgetOverrunResult: false,
  configuredBudgetMsValue: 5000,
  parsedTypePercent: 99.5,
  buildWithSourceMapsResult: false,
  runPlan: defaultPlan(),
  liveActors: [],
  liveActorsCalls: [],
  envSnapshotCounter: 0,
  churnNotes: [],
  churnNotesCalls: [],
  pnpmChurnedResults: [false],
  rawProfileCounts: [1],
  coverableFileCount: 5,
  coverageIncludeConfig: ['src/**/*.ts'],
  conversionEmptyResult: false,
  retryForChurnResults: [false],
  retryForEmptyResults: [false],
  quiescenceCalls: [],
  suiteResultsQueue: [],
  executeSuitesCalls: [],
  quietCommandQueue: [],
  quietCommandCalls: [],
  convertChildrenError: undefined,
  convertChildrenResult: true,
  mergeCoverageError: undefined,
  mergeCoverageResult: {
    coveredLines: 10,
    totalLines: 10,
    totalStatements: 10,
    files: { 'a.ts': {} },
  },
  mergeCoverageCalls: [],
  typeCoverageRecordResult: { exitCode: 0, percent: 99.5 },
  typeCoverageRecordCalls: [],
  bunLaneInvokeRunner: false,
  bunLaneResult: {
    aggregate: {
      coveredLines: 10,
      totalLines: 10,
      totalStatements: 10,
      files: {},
    },
    exitCode: 0,
    lanes: [{ lane: 'fast', wallMs: 10 }],
    wallMs: 10,
  },
  bunLaneCalls: [],
  measureLaneResult: 0,
  measureLaneCalls: [],
  reexecCalls: [],
  assertDepsCalls: [],
  registerActiveRunCalls: 0,
  unregisterActiveRunCalls: 0,
  readmeBadgeFormResult: undefined,
  makeCoverageBadgeResult: 0,
  makeCoverageBadgeCalls: [],
  phaseTimings: [{ name: 'resolve run plan', wallMs: 5 }],
  phaseStartCalls: [],
  phaseEndCalls: [],
  runMainCalls: [],
  runMainAsyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_MODULES: Record<string, string> = {
  'mock:run-script-output': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function getScriptArgs() { return s.scriptArgs }
    export function getScriptLogger() {
      return {
        log(message) { s.loggerCalls.push({ level: 'log', message }) },
        warn(message) { s.loggerCalls.push({ level: 'warn', message }) },
        error(message) { s.loggerCalls.push({ level: 'error', message }) },
        group() { s.loggerCalls.push({ level: 'group' }) },
        groupEnd() { s.loggerCalls.push({ level: 'groupEnd' }) },
      }
    }
  `,
  'mock:run-scratch-isolation': 'export {}',
  'mock:run-capacity': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function createCoverageCapacity() {
      return {
        async refresh(args) {
          s.capacityRefreshCalls.push(args)
          if (s.capacityRefreshError) throw s.capacityRefreshError
        },
        budget(baseMs) {
          s.capacityBudgetCalls.push(baseMs)
          return {
            effectiveMs: baseMs * s.capacityMultiplier,
            multiplier: s.capacityMultiplier,
            reason: 'normal',
          }
        },
      }
    }
    export function createCoverageBaselineVerifier(capacity, ms) {
      return async () => { capacity.budget(ms) }
    }
    export async function measureCapacityCoveragePhase(_capacity, _name, fn) {
      return await fn()
    }
  `,
  'mock:run-budget-allowances': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function coverageRunBudgetMs(_policy, baseMs) {
      return s.coverageRunBudgetMsValue ?? baseMs
    }
    export function readCoverageBudgets(root, options) {
      s.readBudgetsCalls.push({ root, options })
      if (s.readBudgetsError) throw s.readBudgetsError
      return s.budgetPolicy
    }
  `,
  'mock:run-options': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export const COVERAGE_HELP = 'mock help'
    export function coverageBaselineLane(values, scope) {
      s.coverageBaselineLaneCalls.push({ values, scope })
      return scope
    }
    export function parseCoverageOptions() { return s.parsedOptions }
  `,
  'mock:run-error-message': `
    export function errorMessage(e) {
      return e instanceof Error ? e.message : String(e)
    }
  `,
  'mock:run-strict': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function strictDeleteSync(target, options) {
      s.strictDeleteCalls.push({ target, options })
    }
  `,
  'mock:run-debug': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function debugNs(ns, msg) { s.debugCalls.push({ ns, msg }) }
  `,
  'mock:run-active-run': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function registerActiveRun() { s.registerActiveRunCalls += 1 }
    export function unregisterActiveRun() { s.unregisterActiveRunCalls += 1 }
  `,
  'mock:run-is-main': 'export function isMainModule() { return true }',
  'mock:run-main': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
    export async function runMainAsync(fn) {
      s.runMainAsyncCalls.push(fn)
      await fn()
    }
  `,
  'mock:run-workspace-install': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function assertWorkspaceDependenciesInstalled(root) {
      s.assertDepsCalls.push(root)
    }
  `,
  'mock:run-gen-badge': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function makeCoverageBadge(opts) {
      s.makeCoverageBadgeCalls.push(opts)
      return s.makeCoverageBadgeResult
    }
  `,
  'mock:run-lib-badge': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function readmeBadgeForm() { return s.readmeBadgeFormResult }
  `,
  'mock:run-group-thresholds': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function groupThresholdFailures(rootPath, files, groupThresholds) {
      s.groupThresholdCalls.push({ rootPath, files, groupThresholds })
      return s.groupFailures
    }
  `,
  'mock:run-execution': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export class IncompleteChildCaptureError extends Error {}
    export async function buildChildrenCoverageReport() {
      if (s.convertChildrenError) throw s.convertChildrenError
      return s.convertChildrenResult
    }
    export async function buildWithSourceMaps() {
      return s.buildWithSourceMapsResult
    }
    export function captureEnvSnapshot() {
      s.envSnapshotCounter += 1
      return { lockfileMtimeMs: 1, pnpmDirMtimeMs: 2, startedAt: s.envSnapshotCounter }
    }
    export function collectChurnNotes(snapshot) {
      s.churnNotesCalls.push(snapshot)
      return s.churnNotes
    }
    export function collectLiveActorNotes(windowMs) {
      s.liveActorsCalls.push(windowMs)
      return s.liveActors
    }
    export function countCoverableFiles() { return s.coverableFileCount }
    export function countRawV8Profiles() {
      return s.rawProfileCounts.length > 1
        ? s.rawProfileCounts.shift()
        : s.rawProfileCounts[0]
    }
    export async function executeTestSuites(mainArgs, isolatedArgs, options) {
      s.executeSuitesCalls.push({ mainArgs, isolatedArgs, options })
      return s.suiteResultsQueue.length > 0
        ? s.suiteResultsQueue.shift()
        : {
            combined: { exitCode: 0, stdout: '', stderr: '' },
            isolatedResult: undefined,
            mainResult: { exitCode: 0, stdout: '', stderr: '' },
          }
    }
    export function isChurnAttributableFailure() { return false }
    export function isConversionEmptyDespiteProfiles() { return s.conversionEmptyResult }
    export function pnpmDirChurned() {
      return s.pnpmChurnedResults.length > 1
        ? s.pnpmChurnedResults.shift()
        : s.pnpmChurnedResults[0]
    }
    export function reexecWithHeapHeadroom(filePath) { s.reexecCalls.push(filePath) }
    export function resolveRunPlan() { return s.runPlan }
    export async function runQuietCommand(args, config) {
      s.quietCommandCalls.push({ args, config })
      return s.quietCommandQueue.length > 0
        ? s.quietCommandQueue.shift()
        : { exitCode: 0, stdout: '', stderr: '' }
    }
    export function shouldRetryForChurn() {
      return s.retryForChurnResults.length > 1
        ? s.retryForChurnResults.shift()
        : s.retryForChurnResults[0]
    }
    export function shouldRetryForEmptyConversion() {
      return s.retryForEmptyResults.length > 1
        ? s.retryForEmptyResults.shift()
        : s.retryForEmptyResults[0]
    }
    export async function waitForPnpmQuiescence(opts) { s.quiescenceCalls.push(opts) }
  `,
  'mock:run-report': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function buildSuiteFailureReport(name) {
      return s.suiteFailureLinesMap[name] ?? []
    }
    export function cleanOutputText(text) { return text.trim() }
    export function computeThresholdFailures(aggregate, thresholds) {
      s.checkThresholdsCalls.push({ aggregate, thresholds })
      return s.thresholdFailures
    }
    export function evaluateBudgetOverrun() { return s.budgetOverrunResult }
    export function parseTypeCoveragePercentValue() { return s.parsedTypePercent }
    export function renderCodeCoverageDisplay(mainOutput, combinedOutput, aggregateCoverage, config) {
      s.displayCalls.push({ mainOutput, combinedOutput, aggregateCoverage, config })
    }
    export function reportCoverageHeader() { s.reportHeaderCalls += 1 }
    export function reportCoverageSuccess() { s.reportSuccessCalls += 1 }
    export function resolveConfiguredTestBudgetMs() { return s.configuredBudgetMsValue }
    export function isCoverageAgent() { return s.isCoverageAgentValue }
  `,
  'mock:run-test-budget': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function coverBudgetMs() { return s.coverBudgetMsValue }
  `,
  'mock:run-lane-budget': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function capacityCoveragePolicy(policy) { return policy }
    export function createSuiteBudget() {
      return {
        get totalMs() { return s.suiteBudgetTotalMs },
        get originalTotalMs() { return s.suiteBudgetOriginalTotalMs },
        async refresh(args) { s.suiteBudgetRefreshCalls.push(args) },
        remainingRunMs() {
          return s.suiteBudgetRemainingQueue.length > 1
            ? s.suiteBudgetRemainingQueue.shift()
            : s.suiteBudgetRemainingQueue[0]
        },
      }
    }
  `,
  'mock:run-scope': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export let COVERAGE_SCOPE = undefined
    s.setCoverageScope = value => { COVERAGE_SCOPE = value }
  `,
  'mock:run-types-report': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function recordTypeCoverageResult(opts) {
      s.typeCoverageRecordCalls.push(opts)
      return s.typeCoverageRecordResult
    }
  `,
  'mock:run-measure': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export async function measureCoverageLane(opts) {
      s.measureLaneCalls.push(opts)
      return s.measureLaneResult
    }
  `,
  'mock:run-vitest-coverage-config': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function resolveCoverageConfig() {
      return { include: s.coverageIncludeConfig }
    }
  `,
  'mock:run-ensure-node': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function ensurePinnedNode() { s.ensurePinnedNodeCalls += 1 }
  `,
  'mock:run-paths': `
    export const REPO_ROOT = ${JSON.stringify(REPO_ROOT_FIXTURE)}
    export const COVERAGE_DIR = ${JSON.stringify(COVERAGE_DIR_FIXTURE)}
    export const COVERAGE_SCRATCH_DIR = ${JSON.stringify(SCRATCH_DIR_FIXTURE)}
    export const COVERAGE_SUMMARY_PATH = ${JSON.stringify(SUMMARY_PATH_FIXTURE)}
  `,
  'mock:run-bun-lanes': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export async function runBunCoverageLanes(opts) {
      s.bunLaneCalls.push(opts)
      if (s.bunLaneInvokeRunner) {
        await opts.runner(['bun', 'test'], { timeoutMs: 1234 })
      }
      return s.bunLaneResult
    }
  `,
  'mock:run-phases': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function coveragePhaseTimings() { return s.phaseTimings }
    export function startCoveragePhase(name) {
      s.phaseStartCalls.push(name)
      return () => { s.phaseEndCalls.push(name) }
    }
  `,
  'mock:run-native-report': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export async function runNativeCoverageLanes(aggregate, options) {
      s.nativeCalls.push({ aggregate, options })
      return s.nativeResult
    }
  `,
  'mock:run-line-totals': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export function cumulativeCoverageFailure(cumulative, options) {
      s.cumulativeCalls.push({ cumulative, options })
      return s.cumulativeFailure
    }
  `,
  'mock:run-coverage-merge': `
    const s = globalThis[Symbol.for('vowen.test.coverRunMocks')]
    export class MissingTierCoverageError extends Error {}
    export async function mergeCoverageFinal(opts) {
      s.mergeCoverageCalls.push(opts)
      if (s.mergeCoverageError) throw s.mergeCoverageError
      return s.mergeCoverageResult
    }
  `,
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES[url]
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/run.mts')) {
      const map: Record<string, string> = {
        '../process/script-output.mts': 'mock:run-script-output',
        './scratch-isolation.mts': 'mock:run-scratch-isolation',
        './capacity.mts': 'mock:run-capacity',
        './budget-allowances.mts': 'mock:run-budget-allowances',
        './options.mts': 'mock:run-options',
        '../setup/lib/error-message.mjs': 'mock:run-error-message',
        '../fs/strict.mts': 'mock:run-strict',
        './debug.mts': 'mock:run-debug',
        '../process/active-run-marker.mts': 'mock:run-active-run',
        '../process/is-main-module.mts': 'mock:run-is-main',
        '../process/main/run.mts': 'mock:run-main',
        '../lib/workspace-installation.mts': 'mock:run-workspace-install',
        '../gen/coverage-badge.mts': 'mock:run-gen-badge',
        '../lib/coverage-badge.mts': 'mock:run-lib-badge',
        './group-thresholds.mts': 'mock:run-group-thresholds',
        './execution.mts': 'mock:run-execution',
        './report.mts': 'mock:run-report',
        '../constants/test-budget.mts': 'mock:run-test-budget',
        './lane-budget.mts': 'mock:run-lane-budget',
        './scope.mts': 'mock:run-scope',
        './types/report.mts': 'mock:run-types-report',
        './measure.mts': 'mock:run-measure',
        '../../../.config/vitest.coverage.vowen.config.mts':
          'mock:run-vitest-coverage-config',
        '../lib/ensure-node.mts': 'mock:run-ensure-node',
        '../paths.mts': 'mock:run-paths',
        './bun-lanes.mts': 'mock:run-bun-lanes',
        './phases.mts': 'mock:run-phases',
        './native-report.mts': 'mock:run-native-report',
        './line-totals.mts': 'mock:run-line-totals',
        '../util/coverage-merge.mts': 'mock:run-coverage-merge',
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
  MissingTierCoverageError,
  applyCoverageGates,
  checkThresholds,
  cleanOutput,
  convertAndMergeCoverage,
  convertChildrenCoverage,
  describeChurnSince,
  describeLiveActors,
  displayCodeCoverage,
  executeCoverEntrypoint,
  extractSuiteFailureLines,
  main,
  parseTypeCoveragePercent,
  reportSuiteFailureContext,
  resolveTestBudgetMs,
  runBunRunnerLane,
  runCoverEntrypoint,
  runCoverageAttempts,
  runQuiet,
  runTestSuites,
  runTypeCoverageOnlyLane,
  runVitestRunnerLane,
  snapshotEnvState,
  warnIfOverBudget,
  warnOnLiveActors,
} = await import('../../../../.vowen/scripts/cover/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  const prevCoverage = process.env['COVERAGE']
  const prevLane = process.env['VOWEN_LANE']
  const prevCoverLane = process.env['VOWEN_COVER_LANE']
  const prevStrictTiers = process.env['VOWEN_COVER_STRICT_TIERS']
  t.after(() => {
    process.exitCode = prevExitCode
    const restoreEnv = (key: string, val: string | undefined) => {
      if (val === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = val
      }
    }
    restoreEnv('COVERAGE', prevCoverage)
    restoreEnv('VOWEN_LANE', prevLane)
    restoreEnv('VOWEN_COVER_LANE', prevCoverLane)
    restoreEnv('VOWEN_COVER_STRICT_TIERS', prevStrictTiers)
    mockState.setCoverageScope(undefined)
  })

  process.exitCode = undefined
  delete process.env['VOWEN_COVER_STRICT_TIERS']
  mockState.setCoverageScope(undefined)

  rmSync(REPO_ROOT_FIXTURE, { recursive: true, force: true })
  mkdirSync(COVERAGE_DIR_FIXTURE, { recursive: true })
  mkdirSync(SCRATCH_DIR_FIXTURE, { recursive: true })

  mockState.scriptArgs = []
  mockState.loggerCalls.length = 0
  mockState.parsedOptions = {}
  mockState.coverageBaselineLaneCalls.length = 0
  mockState.capacityRefreshError = undefined
  mockState.capacityRefreshCalls.length = 0
  mockState.capacityMultiplier = 1
  mockState.capacityBudgetCalls.length = 0
  mockState.budgetPolicy = defaultBudgetPolicy()
  mockState.readBudgetsCalls.length = 0
  mockState.readBudgetsError = undefined
  mockState.coverBudgetMsValue = 60_000
  mockState.coverageRunBudgetMsValue = undefined
  mockState.suiteBudgetTotalMs = 60_000
  mockState.suiteBudgetOriginalTotalMs = 60_000
  mockState.suiteBudgetRemainingQueue = [30_000]
  mockState.suiteBudgetRefreshCalls.length = 0
  mockState.strictDeleteCalls.length = 0
  mockState.debugCalls.length = 0
  mockState.ensurePinnedNodeCalls = 0
  mockState.reportHeaderCalls = 0
  mockState.reportSuccessCalls = 0
  mockState.isCoverageAgentValue = false
  mockState.thresholdFailures = []
  mockState.checkThresholdsCalls.length = 0
  mockState.groupFailures = []
  mockState.groupThresholdCalls.length = 0
  mockState.cumulativeFailure = undefined
  mockState.cumulativeCalls.length = 0
  mockState.nativeResult = {
    exitCode: 0,
    cumulative: { covered: 10, total: 10 },
  }
  mockState.nativeCalls.length = 0
  mockState.displayCalls.length = 0
  mockState.suiteFailureLinesMap = {}
  mockState.budgetOverrunResult = false
  mockState.configuredBudgetMsValue = 5000
  mockState.parsedTypePercent = 99.5
  mockState.buildWithSourceMapsResult = false
  mockState.runPlan = defaultPlan()
  mockState.liveActors = []
  mockState.liveActorsCalls.length = 0
  mockState.envSnapshotCounter = 0
  mockState.churnNotes = []
  mockState.churnNotesCalls.length = 0
  mockState.pnpmChurnedResults = [false]
  mockState.rawProfileCounts = [1]
  mockState.coverableFileCount = 5
  mockState.coverageIncludeConfig = ['src/**/*.ts']
  mockState.conversionEmptyResult = false
  mockState.retryForChurnResults = [false]
  mockState.retryForEmptyResults = [false]
  mockState.quiescenceCalls.length = 0
  mockState.suiteResultsQueue = []
  mockState.executeSuitesCalls.length = 0
  mockState.quietCommandQueue = []
  mockState.quietCommandCalls.length = 0
  mockState.convertChildrenError = undefined
  mockState.convertChildrenResult = true
  mockState.mergeCoverageError = undefined
  mockState.mergeCoverageResult = {
    coveredLines: 10,
    totalLines: 10,
    totalStatements: 10,
    files: { 'a.ts': {} },
  }
  mockState.mergeCoverageCalls.length = 0
  mockState.typeCoverageRecordResult = { exitCode: 0, percent: 99.5 }
  mockState.typeCoverageRecordCalls.length = 0
  mockState.bunLaneInvokeRunner = false
  mockState.bunLaneResult = {
    aggregate: {
      coveredLines: 10,
      totalLines: 10,
      totalStatements: 10,
      files: {},
    },
    exitCode: 0,
    lanes: [{ lane: 'fast', wallMs: 10 }],
    wallMs: 10,
  }
  mockState.bunLaneCalls.length = 0
  mockState.measureLaneResult = 0
  mockState.measureLaneCalls.length = 0
  mockState.reexecCalls.length = 0
  mockState.assertDepsCalls.length = 0
  mockState.registerActiveRunCalls = 0
  mockState.unregisterActiveRunCalls = 0
  mockState.readmeBadgeFormResult = undefined
  mockState.makeCoverageBadgeResult = 0
  mockState.makeCoverageBadgeCalls.length = 0
  mockState.phaseStartCalls.length = 0
  mockState.phaseEndCalls.length = 0
}

test('delegates wrapper helpers and registers isMainModule entrypoint on import', async t => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.fn, executeCoverEntrypoint)

  resetMocks(t)
  mockState.thresholdFailures = ['lines']
  assert.deepEqual(checkThresholds(undefined, { lines: 90 }), ['lines'])
  assert.equal(cleanOutput('  hello  '), 'hello')
  assert.deepEqual(await runQuiet(['--version'], { cwd: REPO_ROOT_FIXTURE }), {
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
  assert.equal(resolveTestBudgetMs(), 5000)
  mockState.budgetOverrunResult = true
  assert.equal(warnIfOverBudget(6000, 5000), true)
  assert.equal(parseTypeCoveragePercent('99.5%'), 99.5)
  mockState.suiteFailureLinesMap = { main: ['failed line'] }
  assert.deepEqual(
    extractSuiteFailureLines('main', { exitCode: 1, stdout: '', stderr: '' }),
    ['failed line'],
  )
  const snap = snapshotEnvState()
  assert.equal(snap.startedAt, 1)
  mockState.liveActors = ['actor-a']
  assert.deepEqual(describeLiveActors(1000), ['actor-a'])
  mockState.churnNotes = ['churn-a']
  assert.deepEqual(describeChurnSince(snap), ['churn-a'])
  const suites = await runTestSuites(['a'], ['b'])
  assert.equal(suites.combined.exitCode, 0)
  displayCodeCoverage('m', 'c', undefined, {
    showDetail: true,
    typeCoveragePercent: 99,
  })
  assert.equal(mockState.displayCalls.length, 1)
  assert.equal(await convertChildrenCoverage(), true)
})

test('warnOnLiveActors logs grouped warnings only when actors exist', t => {
  resetMocks(t)
  mockState.liveActors = []
  warnOnLiveActors()
  assert.equal(mockState.loggerCalls.length, 0)

  mockState.liveActors = ['pnpm install (pid 10)', 'vitest (pid 11)']
  warnOnLiveActors()
  assert.deepEqual(mockState.loggerCalls, [
    {
      level: 'warn',
      message:
        'Live foreign actor(s) detected — baseline results may be churn-poisoned:',
    },
    { level: 'group' },
    { level: 'warn', message: 'pnpm install (pid 10)' },
    { level: 'warn', message: 'vitest (pid 11)' },
    { level: 'groupEnd' },
  ])
})

test('applyCoverageGates handles missing aggregate, threshold/group/cumulative warnings, scoped runs, and native exit codes', async t => {
  resetMocks(t)
  mockState.thresholdFailures = ['lines']
  mockState.groupFailures = ['core']
  mockState.cumulativeFailure = 'cumulative below 80%'
  mockState.nativeResult = { exitCode: 3, cumulative: { covered: 1, total: 2 } }
  mockState.isCoverageAgentValue = true

  // Unscoped, aggregate missing with thresholds, exitCode 0 -> becomes 1 (native 3 ignored since code !== 0)
  const missingCode = await applyCoverageGates({
    aggregate: undefined,
    combinedOutput: 'c',
    exitCode: 0,
    mainOutput: 'm',
    showDetail: true,
    thresholds: { lines: 90 },
    typeCoveragePercent: undefined,
  })
  assert.equal(missingCode, 1)
  assert.ok(
    mockState.loggerCalls.some(
      c =>
        c.level === 'error' &&
        c.message?.includes('Coverage aggregate is missing'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(
      c =>
        c.level === 'warn' && c.message?.includes('Coverage below threshold'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(
      c =>
        c.level === 'warn' &&
        c.message?.includes('Grouped coverage below threshold'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(
      c => c.level === 'warn' && c.message?.includes('cumulative below 80%'),
    ),
  )

  // Unscoped with aggregate present, budgetPolicy provided, exitCode 0 -> native exitCode 3 propagates
  mockState.loggerCalls.length = 0
  mockState.thresholdFailures = []
  mockState.groupFailures = []
  mockState.cumulativeFailure = undefined
  const nativeFailCode = await applyCoverageGates({
    aggregate: {
      coveredLines: 8,
      totalLines: 10,
      totalStatements: 10,
      files: {},
    },
    budgetPolicy: mockState.budgetPolicy,
    combinedOutput: 'c',
    exitCode: 0,
    mainOutput: 'm',
    showDetail: false,
    thresholds: { lines: 90 },
    typeCoveragePercent: 98,
  })
  assert.equal(nativeFailCode, 3)

  // Scoped run skips threshold, group, cumulative, and missing aggregate checks
  mockState.setCoverageScope('fast')
  mockState.nativeResult = { exitCode: 0, cumulative: { covered: 1, total: 1 } }
  const scopedCode = await applyCoverageGates({
    aggregate: undefined,
    combinedOutput: '',
    exitCode: 0,
    mainOutput: '',
    showDetail: true,
    thresholds: { lines: 90 },
    typeCoveragePercent: undefined,
  })
  assert.equal(scopedCode, 0)
  const lastDisplay = mockState.displayCalls.at(-1)!
  assert.equal((lastDisplay.config as { partial?: boolean }).partial, true)
})

test('runBunRunnerLane executes runner, writes budget report, handles notApplicable and buildFailed', async t => {
  resetMocks(t)
  mockState.bunLaneInvokeRunner = true
  mockState.bunLaneResult = {
    aggregate: undefined,
    exitCode: 0,
    lanes: [{ lane: 'mid' }],
    notApplicable: true,
    wallMs: 25,
  }

  const notAppExit = await runBunRunnerLane({
    buildFailed: false,
    plan: mockState.runPlan,
    showDetail: true,
  })
  assert.equal(notAppExit, 0)
  assert.equal(mockState.quietCommandCalls.length, 1)
  const report = JSON.parse(
    readFileSync(
      path.join(COVERAGE_DIR_FIXTURE, 'test-budget-report.json'),
      'utf8',
    ),
  ) as { runner: string; scope: string }
  assert.equal(report.runner, 'bun')
  assert.equal(report.scope, 'full')

  // notApplicable with buildFailed: true returns 1
  assert.equal(
    await runBunRunnerLane({
      buildFailed: true,
      plan: mockState.runPlan,
      showDetail: true,
    }),
    1,
  )

  // Applicable bun lane runs applyCoverageGates and respects buildFailed
  mockState.setCoverageScope('fast')
  mockState.bunLaneResult = {
    aggregate: {
      coveredLines: 9,
      totalLines: 10,
      totalStatements: 10,
      files: {},
    },
    exitCode: 0,
    lanes: [{ lane: 'fast' }],
    notApplicable: false,
    wallMs: 50,
  }
  const appPass = await runBunRunnerLane({
    budgetPolicy: mockState.budgetPolicy,
    buildFailed: false,
    plan: { ...mockState.runPlan, configPath: undefined },
    showDetail: false,
  })
  assert.equal(appPass, 0)

  const appBuildFail = await runBunRunnerLane({
    budgetPolicy: mockState.budgetPolicy,
    buildFailed: true,
    plan: mockState.runPlan,
    showDetail: false,
  })
  assert.equal(appBuildFail, 1)
})

test('runTypeCoverageOnlyLane prints summary when percent is present and respects isCoverageAgent', async t => {
  resetMocks(t)
  mockState.isCoverageAgentValue = false
  mockState.typeCoverageRecordResult = { exitCode: 0, percent: 98.765 }
  assert.equal(await runTypeCoverageOnlyLane(['tc']), 0)
  assert.deepEqual(
    mockState.loggerCalls.map(c => c.message),
    [
      ' Coverage Summary',
      ' ───────────────────────────────',
      ' Type Coverage: 98.77%',
    ],
  )

  mockState.loggerCalls.length = 0
  mockState.isCoverageAgentValue = true
  mockState.typeCoverageRecordResult = { exitCode: 2, percent: 91.2 }
  assert.equal(await runTypeCoverageOnlyLane(['tc']), 2)
  assert.deepEqual(
    mockState.loggerCalls.map(c => c.message),
    [' Type Coverage: 91.20%'],
  )

  mockState.loggerCalls.length = 0
  mockState.typeCoverageRecordResult = { exitCode: 1, percent: undefined }
  assert.equal(await runTypeCoverageOnlyLane(['tc']), 1)
  assert.equal(mockState.loggerCalls.length, 0)
})

test('convertAndMergeCoverage distinguishes IncompleteChildCaptureError, generic conversion errors, MissingTierCoverageError, and generic merge errors', async t => {
  resetMocks(t)
  mockState.convertChildrenError = new IncompleteChildCaptureError(
    'missing child',
  )
  mockState.mergeCoverageError = new MissingTierCoverageError(
    'missing isolated',
  )
  const bothTyped = await convertAndMergeCoverage({
    expectedTiers: ['shared', 'isolated'],
  })
  assert.equal(bothTyped.captureIncomplete, true)
  assert.equal(bothTyped.tierDropped, true)
  assert.equal(bothTyped.aggregateCoverage, undefined)
  assert.match(
    mockState.loggerCalls[0]!.message!,
    /Subprocess coverage capture incomplete: missing child/,
  )
  assert.match(
    mockState.loggerCalls[1]!.message!,
    /Coverage tier dropped: missing isolated/,
  )

  mockState.loggerCalls.length = 0
  mockState.convertChildrenError = new Error('bad v8 json')
  mockState.mergeCoverageError = new Error('merge exploded')
  const bothGeneric = await convertAndMergeCoverage({
    expectedTiers: undefined,
  })
  assert.equal(bothGeneric.captureIncomplete, true)
  assert.equal(bothGeneric.tierDropped, false)
  assert.match(
    mockState.loggerCalls[0]!.message!,
    /Subprocess coverage conversion failed: bad v8 json/,
  )
  assert.match(
    mockState.loggerCalls[1]!.message!,
    /Could not compute aggregate coverage: merge exploded/,
  )
})

test('runCoverageAttempts handles timeout, empty-include skip warning, churn retry, and empty-conversion budget exhaustion', async t => {
  resetMocks(t)
  // 1. Timed out suite breaks immediately
  mockState.suiteResultsQueue = [
    {
      combined: {
        exitCode: 1,
        stdout: '',
        stderr: 'timed out',
        timedOut: true,
      },
      isolatedResult: undefined,
      mainResult: { exitCode: 1, stdout: '', stderr: 'timed out' },
    },
  ]
  const timedOut = await runCoverageAttempts({
    budgetMs: 1000,
    expectedTiers: undefined,
    isolatedVitestArgs: undefined,
    mainVitestArgs: ['run'],
  })
  assert.equal(timedOut.suiteResults.combined.timedOut, true)
  assert.equal(mockState.executeSuitesCalls.length, 1)

  // 2. Scoped run with rawProfileCount > 0 and coverableFileCount === 0 logs skip warning, plus churn retry succeeds on attempt 2
  mockState.loggerCalls.length = 0
  mockState.executeSuitesCalls.length = 0
  mockState.setCoverageScope('mid')
  mockState.coverableFileCount = 0
  mockState.coverageIncludeConfig = undefined
  mockState.rawProfileCounts = [2, 2]
  mockState.suiteFailureLinesMap = { 'main-attempt-1': ['transient error'] }
  mockState.churnNotes = ['pnpm lock changed']
  mockState.retryForChurnResults = [true, false]
  mockState.suiteBudgetRemainingQueue = [5000, 4000, 4000]
  mockState.suiteResultsQueue = [
    {
      combined: { exitCode: 1, stdout: '', stderr: 'enoent' },
      isolatedResult: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 1, stdout: '', stderr: 'enoent' },
    },
    {
      combined: { exitCode: 0, stdout: 'ok', stderr: '' },
      isolatedResult: { exitCode: 0, stdout: 'ok', stderr: '' },
      mainResult: { exitCode: 0, stdout: 'ok', stderr: '' },
    },
  ]
  const churnRecovered = await runCoverageAttempts({
    budgetMs: 10_000,
    expectedTiers: undefined,
    isolatedVitestArgs: ['iso'],
    mainVitestArgs: ['main'],
  })
  assert.equal(churnRecovered.suiteResults.combined.exitCode, 0)
  assert.equal(mockState.executeSuitesCalls.length, 2)
  assert.equal(mockState.quiescenceCalls.length, 1)
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message?.includes('v8 coverage lane SKIPPED'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message?.includes('Suite failed while node_modules/.pnpm churned'),
    ),
  )

  // 3. Empty conversion retry exhausts retry budget (remainingBudgetMs === 0)
  mockState.loggerCalls.length = 0
  mockState.executeSuitesCalls.length = 0
  mockState.quiescenceCalls.length = 0
  mockState.setCoverageScope(undefined)
  mockState.coverableFileCount = 3
  mockState.coverageIncludeConfig = ['src/**/*.ts']
  mockState.rawProfileCounts = [4]
  mockState.conversionEmptyResult = true
  mockState.retryForChurnResults = [false]
  mockState.retryForEmptyResults = [true]
  mockState.suiteBudgetRemainingQueue = [5000, 1000, 0]
  mockState.suiteResultsQueue = [
    {
      combined: { exitCode: 0, stdout: '', stderr: 'initial' },
      isolatedResult: undefined,
      mainResult: { exitCode: 0, stdout: '', stderr: 'initial' },
    },
  ]
  const exhausted = await runCoverageAttempts({
    budgetMs: 10_000,
    expectedTiers: undefined,
    isolatedVitestArgs: undefined,
    mainVitestArgs: ['main'],
  })
  assert.equal(exhausted.suiteResults.combined.exitCode, 1)
  assert.equal(exhausted.suiteResults.combined.timedOut, true)
  assert.match(
    exhausted.suiteResults.combined.stderr,
    /Coverage retry budget exhausted/,
  )
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message?.includes('Coverage conversion produced empty output'),
    ),
  )
})

test('reportSuiteFailureContext skips passing runs and formats isolated + churn notes for failures', t => {
  resetMocks(t)
  const snap = snapshotEnvState()
  reportSuiteFailureContext({
    envSnapshot: snap,
    suiteResults: {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
    },
  })
  assert.equal(mockState.loggerCalls.length, 0)

  mockState.suiteFailureLinesMap = {
    main: ['main failed'],
    isolated: ['isolated failed'],
  }
  mockState.churnNotes = ['node_modules changed']
  reportSuiteFailureContext({
    envSnapshot: snap,
    suiteResults: {
      combined: { exitCode: 1, stdout: '', stderr: '' },
      isolatedResult: { exitCode: 1, stdout: '', stderr: '' },
      mainResult: { exitCode: 1, stdout: '', stderr: '' },
    },
  })
  assert.deepEqual(mockState.loggerCalls, [
    { level: 'error', message: 'main failed' },
    { level: 'error', message: 'isolated failed' },
    {
      level: 'warn',
      message:
        'Concurrent-churn evidence (weigh failures against this before treating them as regressions):',
    },
    { level: 'group' },
    { level: 'warn', message: 'node_modules changed' },
    { level: 'groupEnd' },
  ])
})

test('runVitestRunnerLane handles strict tiers, incomplete capture, dropped tier, empty conversion, and type coverage', async t => {
  resetMocks(t)
  process.env['VOWEN_COVER_STRICT_TIERS'] = '1'
  mockState.convertChildrenError = new IncompleteChildCaptureError('bad child')
  mockState.mergeCoverageError = new MissingTierCoverageError('bad tier')
  mockState.conversionEmptyResult = true
  mockState.typeCoverageRecordResult = { exitCode: 0, percent: 97.1 }
  mockState.suiteResultsQueue = [
    {
      combined: { exitCode: 0, stdout: 'ok', stderr: '' },
      isolatedResult: { exitCode: 0, stdout: '', stderr: '' },
      mainResult: { exitCode: 0, stdout: 'ok', stderr: '' },
    },
  ]

  const code = await runVitestRunnerLane({
    allowFilteredEmptySuites: false,
    codeOnly: false,
    envSnapshot: snapshotEnvState(),
    isolatedVitestArgs: ['iso'],
    mainVitestArgs: ['main'],
    showDetail: true,
    thresholds: { lines: 90 },
    typeCoverageArgs: ['tc'],
  })
  assert.equal(code, 1)
  assert.deepEqual(mockState.mergeCoverageCalls[0]!.expectedTiers, [
    'shared',
    'isolated',
  ])
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message?.includes('Coverage conversion produced empty output despite'),
    ),
  )

  // codeOnly skips type coverage and existing non-zero exitCode is preserved
  mockState.convertChildrenError = new IncompleteChildCaptureError(
    'bad child 2',
  )
  mockState.mergeCoverageError = new MissingTierCoverageError('bad tier 2')
  mockState.conversionEmptyResult = true
  mockState.suiteResultsQueue = [
    {
      combined: { exitCode: 2, stdout: '', stderr: 'fail' },
      isolatedResult: undefined,
      mainResult: { exitCode: 2, stdout: '', stderr: 'fail' },
    },
  ]
  mockState.typeCoverageRecordCalls.length = 0
  const preservedCode = await runVitestRunnerLane({
    allowFilteredEmptySuites: true,
    codeOnly: true,
    envSnapshot: snapshotEnvState(),
    isolatedVitestArgs: undefined,
    mainVitestArgs: ['main'],
    showDetail: false,
    thresholds: undefined,
    typeCoverageArgs: ['tc'],
  })
  assert.equal(preservedCode, 2)
  assert.deepEqual(mockState.mergeCoverageCalls[1]!.expectedTiers, ['shared'])
  assert.equal(mockState.typeCoverageRecordCalls.length, 0)
})

test('main handles capacity refresh errors, existing budget report deletion, config errors, bun/vitest/measure/type-only branches, and catch errors', async t => {
  resetMocks(t)

  // 1. capacity.refresh() throws
  mockState.capacityRefreshError = new Error('capacity down')
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.loggerCalls.some(
      c => c.level === 'error' && c.message === 'capacity down',
    ),
  )

  // 2. existing test-budget-report.json deleted, plan.configErrors reported
  resetMocks(t)
  const reportPath = path.join(COVERAGE_DIR_FIXTURE, 'test-budget-report.json')
  writeFileSync(reportPath, '{}', 'utf8')
  mockState.runPlan.configErrors = ['bad config 1', 'bad config 2']
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.strictDeleteCalls.length, 1)
  assert.deepEqual(
    mockState.loggerCalls.filter(c => c.level === 'error').map(c => c.message),
    ['bad config 1', 'bad config 2'],
  )

  // 3. bun runner: pass, fail, and --measure error
  resetMocks(t)
  mockState.runPlan.runner = 'bun'
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.reportSuccessCalls, 1)

  mockState.bunLaneResult = {
    aggregate: undefined,
    exitCode: 4,
    lanes: [],
    notApplicable: true,
    wallMs: 1,
  }
  await main()
  assert.equal(process.exitCode, 4)
  assert.ok(
    mockState.loggerCalls.some(
      c => c.level === 'error' && c.message === 'Coverage failed',
    ),
  )

  mockState.parsedOptions = { measure: true }
  await assert.rejects(() => main(), {
    message: 'Coverage measurement requires the Vitest runner.',
  })

  // 4. vitest --measure invalid (no scope) -> caught in try/catch
  resetMocks(t)
  mockState.parsedOptions = { measure: true }
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.loggerCalls.some(
      c =>
        c.level === 'error' &&
        c.message?.includes('Coverage script failed: Coverage measurement'),
    ),
  )

  // 5. vitest --measure valid (with scope)
  resetMocks(t)
  mockState.setCoverageScope('fast')
  mockState.parsedOptions = {
    measure: true,
    expires: '2026-12-31',
    autoBudget: true,
  }
  mockState.measureLaneResult = 0
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(process.env['VOWEN_LANE'], 'fast')
  assert.equal(process.env['VOWEN_COVER_LANE'], 'fast')
  assert.equal(mockState.measureLaneCalls.length, 1)

  // 6. vitest --type-only + buildFailed forces exitCode 1 and logs Coverage failed
  resetMocks(t)
  mockState.parsedOptions = { 'type-only': true }
  mockState.buildWithSourceMapsResult = true
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.loggerCalls.some(
      c => c.level === 'error' && c.message === 'Coverage failed',
    ),
  )

  // 7. vitest normal run with passthroughArgs, --code-only, --summary, passing
  resetMocks(t)
  mockState.parsedOptions = { 'code-only': true, summary: true }
  mockState.runPlan.passthroughArgs = ['some-test.ts']
  mockState.suiteResultsQueue = [
    {
      combined: { exitCode: 0, stdout: '', stderr: '' },
      isolatedResult: undefined,
      mainResult: { exitCode: 0, stdout: '', stderr: '' },
    },
  ]
  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.reportSuccessCalls, 1)
})

test('executeCoverEntrypoint and runCoverEntrypoint manage badge, timing report, active run, and scratch cleanup', async t => {
  // 1. Full coverage run with README badge updates exitCode, updates test-budget-report.json, deletes scratch
  resetMocks(t)
  mockState.scriptArgs = ['--summary', '--code-only']
  mockState.readmeBadgeFormResult = 'shields'
  mockState.makeCoverageBadgeResult = 0
  writeFileSync(path.join(REPO_ROOT_FIXTURE, 'README.md'), '# Repo\n', 'utf8')
  const reportPath = path.join(COVERAGE_DIR_FIXTURE, 'test-budget-report.json')
  // Create report during runBunRunnerLane so main deletes any prior file and bun writes a fresh one
  mockState.runPlan.runner = 'bun'

  await runCoverEntrypoint()

  assert.equal(mockState.runMainAsyncCalls.length, 1)
  assert.equal(mockState.reexecCalls.length, 1)
  assert.equal(mockState.assertDepsCalls[0], REPO_ROOT_FIXTURE)
  assert.equal(mockState.registerActiveRunCalls, 1)
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.deepEqual(mockState.makeCoverageBadgeCalls, [
    { repoRoot: REPO_ROOT_FIXTURE },
  ])
  const updatedReport = JSON.parse(readFileSync(reportPath, 'utf8')) as {
    startedAt: string
    completedAt: string
    commandWallMs: number
    phases: unknown[]
    exitCode: number
  }
  assert.equal(typeof updatedReport.startedAt, 'string')
  assert.equal(typeof updatedReport.completedAt, 'string')
  assert.equal(typeof updatedReport.commandWallMs, 'number')
  assert.equal(updatedReport.exitCode, 0)
  assert.ok(
    mockState.strictDeleteCalls.some(c => c.target === SCRATCH_DIR_FIXTURE),
  )

  // 2. When main() throws (e.g. bun + --measure), finally updates report with exitCode 1 and skips scratch cleanup
  resetMocks(t)
  mockState.runPlan.runner = 'bun'
  mockState.parsedOptions = { measure: true }
  mockState.readBudgetsError = undefined
  // Simulate test-budget-report.json existing if written before failure by keeping it absent first, or test non-completed branch with pre-existing report after main checks
  await assert.rejects(() => executeCoverEntrypoint(), {
    message: 'Coverage measurement requires the Vitest runner.',
  })
  assert.equal(mockState.unregisterActiveRunCalls, 1)
  assert.ok(
    !mockState.strictDeleteCalls.some(c => c.target === SCRATCH_DIR_FIXTURE),
  )

  // 3. When readBudgets throws after reportPath check? Simulate reportPath written via makeCoverageBadge or pre-existing when main throws before reportPath delete:
  // Actually main deletes reportPath only after readCoverageBudgets succeeds! So if readBudgetsError throws while reportPath exists, finally hits completed=false WITH reportPath existing!
  resetMocks(t)
  writeFileSync(reportPath, JSON.stringify({ existing: true }), 'utf8')
  mockState.readBudgetsError = new Error('bad budget')
  await assert.rejects(() => executeCoverEntrypoint(), {
    message: 'bad budget',
  })
  const failedReport = JSON.parse(readFileSync(reportPath, 'utf8')) as {
    existing: boolean
    exitCode: number
  }
  assert.equal(failedReport.existing, true)
  assert.equal(failedReport.exitCode, 1)

  // 4. Non-zero exitCode skips badge and scratch cleanup
  resetMocks(t)
  mockState.scriptArgs = []
  mockState.runPlan.runner = 'bun'
  mockState.bunLaneResult = {
    aggregate: undefined,
    exitCode: 2,
    lanes: [],
    notApplicable: true,
    wallMs: 5,
  }
  await executeCoverEntrypoint()
  assert.equal(process.exitCode, 2)
  assert.equal(mockState.makeCoverageBadgeCalls.length, 0)
  assert.ok(
    !mockState.strictDeleteCalls.some(c => c.target === SCRATCH_DIR_FIXTURE),
  )
})
