import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveCoverageBudgets } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type { LaneCoverageTotals } from '../../../../.vowen/scripts/cover/line-totals.mts'
import type { NativeLanesOutcome } from '../../../../.vowen/scripts/cover/native-lanes.mts'

interface NativeReportMockState {
  coverageDir: string
  coverageScratchDir: string
  coverageSummaryPath: string
  repoRoot: string
  coverageScope: 'fast' | 'mid' | 'slow' | undefined
  setScope?: ((scope: 'fast' | 'mid' | 'slow' | undefined) => void) | undefined
  reportedSpentMs: Partial<Record<'fast' | 'mid' | 'slow', number>>
  nativeOutcome: NativeLanesOutcome
  combinedResult: LaneCoverageTotals | undefined
  runNativeLanesCalls: Array<Record<string, unknown>>
  persistLaneSummaryCalls: Array<{
    coverageDir: string
    outcome: NativeLanesOutcome
  }>
  reportCoverageLanguagesCalls: Array<readonly string[]>
  combineWithTsLinesCalls: Array<{
    tsLines: { coveredLines: number; totalLines: number } | undefined
    native: LaneCoverageTotals | undefined
  }>
  rewriteSummaryLinesCalls: Array<{
    summaryPath: string
    cumulative: LaneCoverageTotals
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.nativeReportMocks')
const mockState: NativeReportMockState = {
  coverageDir: '',
  coverageScratchDir: '',
  coverageSummaryPath: '',
  repoRoot: '',
  coverageScope: undefined,
  reportedSpentMs: {},
  nativeOutcome: {
    breakdownLines: [],
    combined: undefined,
    exitCode: 0,
    results: [],
  },
  combinedResult: undefined,
  runNativeLanesCalls: [],
  persistLaneSummaryCalls: [],
  reportCoverageLanguagesCalls: [],
  combineWithTsLinesCalls: [],
  rewriteSummaryLinesCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-report-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export function __getPaths() { return state }
          export const COVERAGE_DIR = state.coverageDir
          export const COVERAGE_SCRATCH_DIR = state.coverageScratchDir
          export const COVERAGE_SUMMARY_PATH = state.coverageSummaryPath
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:native-report-scope') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export let COVERAGE_SCOPE = state.coverageScope
          state.setScope = value => {
            COVERAGE_SCOPE = value
          }
        `,
      }
    }
    if (url === 'mock:native-report-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function getScriptLogger() {
            return { error() {}, warn() {}, log() {} }
          }
        `,
      }
    }
    if (url === 'mock:native-report-report') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export function reportCoverageLanguages(lines) {
            state.reportCoverageLanguagesCalls.push(lines)
          }
        `,
      }
    }
    if (url === 'mock:native-report-lane-budget') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export function reportedSuiteSpentMs() {
            return state.reportedSpentMs
          }
        `,
      }
    }
    if (url === 'mock:native-report-native-lanes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export const defaultLaneCommandRunner = async () => ({
            exitCode: 0,
            stdout: '',
            stderr: '',
            timedOut: false,
          })
          export async function runNativeLanes(config) {
            state.runNativeLanesCalls.push(config)
            return state.nativeOutcome
          }
          export function persistLaneSummary(coverageDir, outcome) {
            state.persistLaneSummaryCalls.push({ coverageDir, outcome })
            return coverageDir + '/lane-summary.json'
          }
        `,
      }
    }
    if (url === 'mock:native-report-line-totals') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeReportMocks')]
          export function combineWithTsLines(tsLines, native) {
            state.combineWithTsLinesCalls.push({ tsLines, native })
            return state.combinedResult
          }
          export function rewriteSummaryLines(summaryPath, cumulative) {
            state.rewriteSummaryLinesCalls.push({ summaryPath, cumulative })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cover/native-report.mts')
    ) {
      const mapping: Record<string, string> = {
        '../paths.mts': 'mock:native-report-paths',
        './scope.mts': 'mock:native-report-scope',
        '../process/script-output.mts': 'mock:native-report-logger',
        './report.mts': 'mock:native-report-report',
        './lane-budget.mts': 'mock:native-report-lane-budget',
        './native-lanes.mts': 'mock:native-report-native-lanes',
        './line-totals.mts': 'mock:native-report-line-totals',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-report-'))
mockState.repoRoot = tempRoot
mockState.coverageDir = path.join(tempRoot, 'coverage')
mockState.coverageScratchDir = path.join(tempRoot, 'scratch')
mockState.coverageSummaryPath = path.join(
  mockState.coverageDir,
  'coverage-summary.json',
)
mkdirSync(mockState.coverageDir, { recursive: true })

const { runNativeCoverageLanes } =
  await import('../../../../.vowen/scripts/cover/native-report.mts')

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetCalls() {
  mockState.runNativeLanesCalls = []
  mockState.persistLaneSummaryCalls = []
  mockState.reportCoverageLanguagesCalls = []
  mockState.combineWithTsLinesCalls = []
  mockState.rewriteSummaryLinesCalls = []
}

test('runNativeCoverageLanes updates test-budget-report.json, persists summary, and rewrites cumulative summary when complete and unscoped', async () => {
  resetCalls()
  mockState.setScope?.(undefined)
  const budgetReportPath = path.join(
    mockState.coverageDir,
    'test-budget-report.json',
  )
  writeFileSync(
    budgetReportPath,
    JSON.stringify({ lanes: [{ lane: 'fast', wallMs: 50 }] }),
    'utf8',
  )

  const policy = resolveCoverageBudgets({ today: '2026-01-01' })
  const combined: LaneCoverageTotals = {
    components: [{ lane: 'rust', unit: 'lines', covered: 8, total: 10 }],
    covered: 8,
    total: 10,
    pct: '80.00',
  }
  const cumulative: LaneCoverageTotals = {
    components: [
      { lane: 'javascript', unit: 'lines', covered: 12, total: 15 },
      { lane: 'rust', unit: 'lines', covered: 8, total: 10 },
    ],
    covered: 20,
    total: 25,
    pct: '80.00',
  }
  mockState.reportedSpentMs = { fast: 50 }
  mockState.nativeOutcome = {
    spentMs: { fast: 120, mid: 30 },
    breakdownLines: ['  rust  lines: 80.00% (8/10)'],
    combined,
    exitCode: 0,
    results: [],
  }
  mockState.combinedResult = cumulative

  const res = await runNativeCoverageLanes(
    { coveredLines: 12, totalLines: 15 },
    { budgetPolicy: policy, complete: true },
  )

  assert.deepEqual(res, { exitCode: 0, cumulative })
  assert.equal(mockState.runNativeLanesCalls.length, 1)
  assert.equal(mockState.runNativeLanesCalls[0]?.['budgetPolicy'], policy)
  assert.equal(
    mockState.runNativeLanesCalls[0]?.['detailDir'],
    path.join(mockState.coverageDir, 'lanes'),
  )
  assert.equal(mockState.runNativeLanesCalls[0]?.['repoRoot'], tempRoot)
  assert.deepEqual(mockState.runNativeLanesCalls[0]?.['spentMs'], { fast: 50 })

  const updatedBudgetReport = JSON.parse(
    readFileSync(budgetReportPath, 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(updatedBudgetReport['repositoryLaneWallMs'], {
    fast: 120,
    mid: 30,
  })
  assert.equal(updatedBudgetReport['suiteWallMs'], 150)

  assert.equal(mockState.persistLaneSummaryCalls.length, 1)
  assert.deepEqual(mockState.reportCoverageLanguagesCalls, [
    ['  rust  lines: 80.00% (8/10)'],
  ])
  assert.equal(mockState.combineWithTsLinesCalls.length, 1)
  assert.equal(mockState.rewriteSummaryLinesCalls.length, 1)
  assert.equal(
    mockState.rewriteSummaryLinesCalls[0]?.summaryPath,
    mockState.coverageSummaryPath,
  )
})

test('runNativeCoverageLanes skips rewriteSummaryLines when COVERAGE_SCOPE is set', async () => {
  resetCalls()
  mockState.setScope?.('fast')
  const budgetReportPath = path.join(
    mockState.coverageDir,
    'test-budget-report.json',
  )
  rmSync(budgetReportPath, { force: true })

  const cumulative: LaneCoverageTotals = {
    components: [{ lane: 'javascript', unit: 'lines', covered: 5, total: 10 }],
    covered: 5,
    total: 10,
    pct: '50.00',
  }
  mockState.nativeOutcome = {
    spentMs: undefined,
    breakdownLines: [],
    combined: undefined,
    exitCode: 0,
    results: [],
  }
  mockState.combinedResult = cumulative

  const res = await runNativeCoverageLanes({ coveredLines: 5, totalLines: 10 })

  assert.deepEqual(res, { exitCode: 0, cumulative })
  assert.equal(existsSync(budgetReportPath), false)
  assert.equal(mockState.combineWithTsLinesCalls.length, 1)
  assert.equal(mockState.rewriteSummaryLinesCalls.length, 0)
})

test('runNativeCoverageLanes omits cumulative when exitCode is non-zero or complete is false', async () => {
  resetCalls()
  mockState.setScope?.(undefined)
  mockState.nativeOutcome = {
    spentMs: { fast: 10 },
    breakdownLines: ['  rust  SKIPPED — missing'],
    combined: undefined,
    exitCode: 1,
    results: [],
  }

  const failedRes = await runNativeCoverageLanes({
    coveredLines: 10,
    totalLines: 10,
  })
  assert.deepEqual(failedRes, { exitCode: 1, cumulative: undefined })
  assert.equal(mockState.combineWithTsLinesCalls.length, 0)
  assert.equal(mockState.rewriteSummaryLinesCalls.length, 0)

  resetCalls()
  mockState.nativeOutcome = {
    spentMs: undefined,
    breakdownLines: [],
    combined: undefined,
    exitCode: 0,
    results: [],
  }
  const incompleteRes = await runNativeCoverageLanes(
    { coveredLines: 10, totalLines: 10 },
    { complete: false },
  )
  assert.deepEqual(incompleteRes, { exitCode: 0, cumulative: undefined })
  assert.equal(mockState.combineWithTsLinesCalls.length, 0)
  assert.equal(mockState.rewriteSummaryLinesCalls.length, 0)
})
