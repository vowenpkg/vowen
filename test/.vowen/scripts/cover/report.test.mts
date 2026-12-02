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
import process from 'node:process'
import test from 'node:test'

import type { LaneCoverageTotals } from '../../../../.vowen/scripts/cover/line-totals.mts'
import type { AggregateCoverage } from '../../../../.vowen/scripts/util/coverage-merge.mts'

interface LogRecord {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface ReportMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  loggerCalls: LogRecord[]
  repoRoot: string
  throwMirrorWrite: boolean
}

const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-report-'))
const COVERAGE_FINAL_FIXTURE = path.join(
  TEMP_ROOT,
  'coverage',
  'coverage-final.json',
)

const MOCK_KEY = Symbol.for('vowen.test.coverReportMocks')
const mockState: ReportMockState = {
  debugCalls: [],
  loggerCalls: [],
  repoRoot: TEMP_ROOT,
  throwMirrorWrite: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:report-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(TEMP_ROOT)}
          export const COVERAGE_FINAL_PATH = ${JSON.stringify(COVERAGE_FINAL_FIXTURE)}
        `,
      }
    }
    if (url === 'mock:report-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverReportMocks')]
          const logger = {
            info(message) { state.loggerCalls.push({ level: 'info', message }) },
            log(message) { state.loggerCalls.push({ level: 'log', message }) },
            warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
            error(message) { state.loggerCalls.push({ level: 'error', message }) },
            fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
            success(message) { state.loggerCalls.push({ level: 'success', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:report-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverReportMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:report-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { writeFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.coverReportMocks')]
          export function writeThroughMirrorLock(filePath, data) {
            if (state.throwMirrorWrite) {
              throw new Error('EACCES mock')
            }
            writeFileSync(filePath, data, 'utf8')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/report.mts')) {
      const map: Record<string, string> = {
        '../fs/mirror-lock.mts': 'mock:report-mirror-lock',
        '../paths.mts': 'mock:report-paths',
        '../process/script-output.mts': 'mock:report-script-output',
        './debug.mts': 'mock:report-debug',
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
  buildSuiteFailureReport,
  cleanOutputText,
  computeThresholdFailures,
  emitCoverageVisibility,
  evaluateBudgetOverrun,
  extractFailingTestFiles,
  isCoverageAgent,
  parseTypeCoveragePercentValue,
  renderCodeCoverageDisplay,
  reportCoverageHeader,
  reportCoverageLanguages,
  reportCoverageSuccess,
  resolveConfiguredTestBudgetMs,
  topUncoveredBranchFiles,
} = await import('../../../../.vowen/scripts/cover/report.mts')
const { TEST_BUDGET_MS } =
  await import('../../../../.vowen/scripts/constants/test-budget.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetState(): void {
  mockState.debugCalls.length = 0
  mockState.loggerCalls.length = 0
  mockState.throwMirrorWrite = false
  rmSync(path.join(TEMP_ROOT, '.cache'), { recursive: true, force: true })
  rmSync(path.join(TEMP_ROOT, '.config'), { recursive: true, force: true })
  rmSync(path.join(TEMP_ROOT, 'coverage'), { recursive: true, force: true })
}

function withEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const prev = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    prev.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of prev) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function makeAggregate(
  overrides: Partial<AggregateCoverage> = {},
): AggregateCoverage {
  return {
    branches: '90.00',
    coveredLines: 95,
    functions: '92.50',
    lines: '95.00',
    statements: '96.00',
    totalLines: 100,
    totalStatements: 100,
    ...overrides,
  }
}

function makeCumulative(): LaneCoverageTotals {
  return {
    components: [
      { covered: 95, lane: 'javascript', total: 100, unit: 'lines' },
    ],
    covered: 95,
    pct: '95.00',
    total: 100,
  }
}

function writeCoverageFinalFixture(
  entries: Record<string, unknown>,
  targetPath = COVERAGE_FINAL_FIXTURE,
): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, JSON.stringify(entries), 'utf8')
}

test('isCoverageAgent detects agent environment variables', t => {
  withEnv(t, {
    CLAUDECODE: undefined,
    CODEX_CI: undefined,
    CURSOR_AGENT: undefined,
  })
  assert.equal(isCoverageAgent(), false)

  withEnv(t, { CLAUDECODE: '1' })
  assert.equal(isCoverageAgent(), true)

  withEnv(t, { CLAUDECODE: undefined, CURSOR_AGENT: '1' })
  assert.equal(isCoverageAgent(), true)

  withEnv(t, { CODEX_CI: 'true', CURSOR_AGENT: undefined })
  assert.equal(isCoverageAgent(), true)
})

test('computeThresholdFailures handles missing thresholds, missing aggregate, and metric checks', () => {
  const aggregate = makeAggregate()
  assert.deepEqual(computeThresholdFailures(aggregate, undefined), [])
  assert.deepEqual(computeThresholdFailures(undefined, { lines: 90 }), [
    'aggregate coverage unavailable (coverage-final.json missing or empty) — cannot verify thresholds',
  ])
  assert.deepEqual(
    computeThresholdFailures(aggregate, {
      branches: 90,
      functions: undefined,
      lines: 95,
      statements: 96,
    }),
    [],
  )
  assert.deepEqual(
    computeThresholdFailures(aggregate, {
      branches: 95,
      functions: 95,
      lines: 99,
      statements: 99,
    }),
    [
      'statements 96.00% < 99%',
      'branches 90.00% < 95%',
      'functions 92.50% < 95%',
      'lines 95.00% < 99%',
    ],
  )
})

test('cleanOutputText strips ANSI escapes and decorative glyphs', () => {
  assert.equal(
    cleanOutputText('  \u001b[33m⚡  ✧\uFE0E  Coverage\u001b[39m  '),
    'Coverage',
  )
})

test('resolveConfiguredTestBudgetMs reads repo budget settings and clamps to ceiling', () => {
  resetState()
  assert.equal(resolveConfiguredTestBudgetMs(), TEST_BUDGET_MS)

  const configPath = path.join(TEMP_ROOT, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(
    configPath,
    JSON.stringify({ vitest: { testBudgetMs: 4200 } }),
    'utf8',
  )
  assert.equal(resolveConfiguredTestBudgetMs(), 4200)

  writeFileSync(
    configPath,
    JSON.stringify({ vitest: { testBudgetMs: TEST_BUDGET_MS + 5000 } }),
    'utf8',
  )
  assert.equal(resolveConfiguredTestBudgetMs(), TEST_BUDGET_MS)
})

test('evaluateBudgetOverrun logs warning block only when suite exceeds budget', () => {
  resetState()
  assert.equal(evaluateBudgetOverrun(5000, 5000), false)
  assert.equal(mockState.loggerCalls.length, 0)

  assert.equal(evaluateBudgetOverrun(12_500, 10_000), true)
  const warns = mockState.loggerCalls.filter(c => c.level === 'warn')
  assert.equal(warns.length, 7)
  assert.match(warns[0]!.message, /12\.5s > 10s/)
})

test('parseTypeCoveragePercentValue extracts percentage or returns undefined', () => {
  assert.equal(parseTypeCoveragePercentValue('(123 / 456) 98.76%'), 98.76)
  assert.equal(parseTypeCoveragePercentValue('type-coverage failed'), undefined)
})

test('extractFailingTestFiles collects, deduplicates, and sorts FAIL and tree entries', () => {
  const files = extractFailingTestFiles([
    'unrelated output',
    ' FAIL  src/zeta.test.mts',
    ' ❯ src/alpha.spec.tsx (4 tests | 2 failed)',
    'FAIL src/alpha.spec.tsx',
    ' ❯ src/ok.test.mts (2 tests | 0 passed)',
  ])
  assert.deepEqual(files, ['src/alpha.spec.tsx', 'src/zeta.test.mts'])
})

test('buildSuiteFailureReport handles success, errors, tail fallback, timeouts, and dump failures', () => {
  resetState()

  assert.deepEqual(
    buildSuiteFailureReport('main', {
      exitCode: 0,
      stderr: '',
      stdout: 'ok',
      timedOut: false,
    }),
    [],
  )

  const withErrors = buildSuiteFailureReport('main', {
    exitCode: 1,
    stderr:
      'ERROR: Coverage for lines (80%) does not meet global threshold (99%)\n',
    stdout: [
      ' FAIL src/b.test.mts',
      ' FAIL src/b.test.mts',
      ' ❯ src/a.test.mts (2 tests | 1 failed)',
      ' Tests  1 failed (2)',
    ].join('\n'),
    timedOut: false,
  })
  assert.equal(withErrors[0], 'main suite failed (exit 1):')
  assert.equal(
    withErrors[1],
    '  failing file(s): src/a.test.mts, src/b.test.mts',
  )
  assert.ok(withErrors.some(line => line.includes('does not meet')))
  const dumpLine = withErrors.find(line => line.includes('full suite output:'))
  assert.ok(dumpLine)
  const dumpPath = dumpLine.replace('  full suite output: ', '')
  assert.equal(existsSync(dumpPath), true)
  assert.match(readFileSync(dumpPath, 'utf8'), /exit 1/)

  const tailLines = Array.from({ length: 15 }, (_, i) => `line-${i + 1}`).join(
    '\n',
  )
  const fallback = buildSuiteFailureReport('isolated', {
    exitCode: 2,
    stderr: '',
    stdout: tailLines,
    timedOut: false,
  })
  assert.equal(fallback[0], 'isolated suite failed (exit 2):')
  assert.equal(
    fallback.some(line => line.includes('line-1 ')),
    false,
  )
  assert.ok(fallback.includes('  line-15'))

  const timeoutWithDeadline = buildSuiteFailureReport('main', {
    exitCode: 124,
    stderr: '[cover] Coverage deadline 1000ms reached',
    stdout: tailLines,
    timedOut: true,
  })
  assert.ok(
    timeoutWithDeadline.includes('  [cover] Coverage deadline 1000ms reached'),
  )
  assert.equal(timeoutWithDeadline.length, 14)

  mockState.throwMirrorWrite = true
  const timeoutWithoutDeadline = buildSuiteFailureReport('main', {
    exitCode: 124,
    stderr: '',
    stdout: 'progress line',
    timedOut: true,
  })
  assert.ok(
    timeoutWithoutDeadline.includes('  [cover] Coverage deadline exceeded.'),
  )
  assert.equal(
    timeoutWithoutDeadline.some(line => line.includes('full suite output:')),
    false,
  )
})

test('topUncoveredBranchFiles handles missing/invalid files and ranks uncovered production files', () => {
  resetState()

  assert.deepEqual(topUncoveredBranchFiles(5), [])

  const badPath = path.join(TEMP_ROOT, 'coverage', 'bad.json')
  mkdirSync(path.dirname(badPath), { recursive: true })
  writeFileSync(badPath, '{not-json', 'utf8')
  assert.deepEqual(topUncoveredBranchFiles(5, badPath), [])

  writeCoverageFinalFixture({
    [path.join(TEMP_ROOT, 'test', 'ignored.mts')]: {
      b: { '0': [0, 0] },
    },
    [path.join(TEMP_ROOT, 'src', 'skip.test.mts')]: {
      b: { '0': [0, 0] },
    },
    [path.join(TEMP_ROOT, 'src', 'nullish.mts')]: null,
    [path.join(TEMP_ROOT, 'src', 'no-branches.mts')]: {
      b: {},
    },
    [path.join(TEMP_ROOT, 'src', 'all-covered.mts')]: {
      b: { '0': [2, 1] },
    },
    [path.join(TEMP_ROOT, 'src', 'low.mts')]: {
      b: { '0': [1, 0] },
    },
    [path.join(TEMP_ROOT, 'src', 'high.mts')]: {
      b: { '0': [0, 0], '1': [1, 0] },
    },
  })

  const ranked = topUncoveredBranchFiles(1)
  assert.deepEqual(ranked, [
    { covered: 1, file: 'src/high.mts', missing: 3, total: 4 },
  ])
  assert.equal(topUncoveredBranchFiles(5).length, 2)
})

test('emitCoverageVisibility logs uncovered files and writes GITHUB_STEP_SUMMARY best-effort', t => {
  resetState()
  withEnv(t, {
    CLAUDECODE: undefined,
    CODEX_CI: undefined,
    CURSOR_AGENT: undefined,
    GITHUB_STEP_SUMMARY: undefined,
  })

  emitCoverageVisibility(undefined)
  assert.equal(mockState.loggerCalls.length, 0)

  writeCoverageFinalFixture({
    [path.join(TEMP_ROOT, 'src', 'gap.mts')]: {
      b: { '0': [1, 0] },
    },
  })

  const summaryFile = path.join(TEMP_ROOT, 'step-summary.md')
  withEnv(t, { GITHUB_STEP_SUMMARY: summaryFile })
  emitCoverageVisibility(makeAggregate(), {
    cumulative: makeCumulative(),
    partial: true,
    showUncovered: true,
    typeCoveragePercent: 98.5,
  })
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message.includes('1/2 branches — src/gap.mts (1 uncovered)'),
    ),
  )
  const summaryText = readFileSync(summaryFile, 'utf8')
  assert.match(summaryText, /### Aggregate code coverage \(Main \+ Isolated\)/)
  assert.match(summaryText, /- Type coverage: 98\.50%/)
  assert.match(summaryText, /Partial executable coverage: 95\.00%/)
  assert.match(summaryText, /#### Top uncovered-branch files/)

  resetState()
  withEnv(t, {
    CLAUDECODE: '1',
    GITHUB_STEP_SUMMARY: path.join(TEMP_ROOT, 'missing-dir', 'summary.md'),
  })
  writeCoverageFinalFixture({
    [path.join(TEMP_ROOT, 'src', 'gap.mts')]: {
      b: { '0': [0, 0] },
    },
  })
  emitCoverageVisibility(makeAggregate())
  assert.equal(mockState.debugCalls.length, 1)
  assert.equal(mockState.debugCalls[0]!.ns, 'vowen:cover')

  resetState()
  const minimalSummary = path.join(TEMP_ROOT, 'minimal-summary.md')
  withEnv(t, { GITHUB_STEP_SUMMARY: minimalSummary })
  emitCoverageVisibility(undefined)
  assert.match(readFileSync(minimalSummary, 'utf8'), /### Code coverage/)
})

test('renderCodeCoverageDisplay handles human, detail, fallback, and agent output modes', t => {
  resetState()
  withEnv(t, {
    CLAUDECODE: undefined,
    CODEX_CI: undefined,
    CURSOR_AGENT: undefined,
    GITHUB_STEP_SUMMARY: undefined,
  })

  const mainOutput = [
    ' % Coverage report from v8',
    '---|---------|----------|---------|---------|',
    'File | % Stmts | % Branch | % Funcs | % Lines |',
    '---|---------|----------|---------|---------|',
    'All files | 88.25 | 80.00 | 90.00 | 88.25 |',
  ].join('\n')
  const combinedOutput = [
    ' Test Files  2 passed (2)',
    '      Tests  5 passed (5)',
    '   Duration  120ms',
  ].join('\n')

  renderCodeCoverageDisplay(mainOutput, combinedOutput, makeAggregate(), {
    cumulative: makeCumulative(),
    showDetail: true,
    typeCoveragePercent: 99.1,
  })
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message.includes(' % Coverage report from v8'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message.includes('Type Coverage: 99.10%'),
    ),
  )
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message.includes('Aggregate Code Coverage (Main + Isolated):'),
    ),
  )

  mockState.loggerCalls.length = 0
  renderCodeCoverageDisplay(mainOutput, 'no summary', undefined, {
    showDetail: true,
    typeCoveragePercent: undefined,
  })
  assert.ok(
    mockState.loggerCalls.some(c =>
      c.message.includes('Code Coverage: 88.25%'),
    ),
  )

  mockState.loggerCalls.length = 0
  renderCodeCoverageDisplay('plain output', 'no summary', undefined, {
    showDetail: true,
    typeCoveragePercent: undefined,
  })
  assert.ok(
    mockState.loggerCalls.some(c => c.message.includes('Code Coverage: 0.00%')),
  )

  withEnv(t, { CLAUDECODE: '1' })
  mockState.loggerCalls.length = 0
  renderCodeCoverageDisplay(mainOutput, combinedOutput, makeAggregate(), {
    cumulative: makeCumulative(),
    partial: true,
    showDetail: true,
    typeCoveragePercent: 97.5,
  })
  assert.deepEqual(mockState.loggerCalls, [
    {
      level: 'log',
      message:
        'Coverage: S 96.00% B 90.00% F 92.50% L 95.00%; types 97.50%; Partial executable coverage: 95.00% (95/100) [javascript 95/100 lines]',
    },
  ])

  mockState.loggerCalls.length = 0
  renderCodeCoverageDisplay(mainOutput, combinedOutput, undefined, {
    showDetail: false,
    typeCoveragePercent: undefined,
  })
  assert.deepEqual(mockState.loggerCalls, [
    { level: 'log', message: 'Coverage: code 88.25%' },
  ])
})

test('reportCoverageSuccess, reportCoverageLanguages, and reportCoverageHeader respect agent mode', t => {
  resetState()
  withEnv(t, {
    CLAUDECODE: undefined,
    CODEX_CI: undefined,
    CURSOR_AGENT: undefined,
  })

  reportCoverageHeader()
  reportCoverageLanguages(['  js: 95%', '  ts: 99%'])
  reportCoverageSuccess()
  assert.deepEqual(mockState.loggerCalls, [
    { level: 'log', message: 'Test Coverage' },
    { level: 'log', message: ' Coverage by language' },
    { level: 'log', message: '  js: 95%' },
    { level: 'log', message: '  ts: 99%' },
    { level: 'success', message: 'Coverage completed successfully' },
  ])

  mockState.loggerCalls.length = 0
  mockState.debugCalls.length = 0
  withEnv(t, { CLAUDECODE: '1' })
  reportCoverageHeader()
  reportCoverageLanguages(['  js: 95%'])
  reportCoverageSuccess()
  assert.equal(mockState.loggerCalls.length, 0)
  assert.deepEqual(mockState.debugCalls, [
    { args: ['  js: 95%'], ns: 'vowen:cover' },
  ])
})
