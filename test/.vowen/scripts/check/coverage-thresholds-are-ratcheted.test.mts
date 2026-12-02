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
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { VowenConfigLocation } from '../../../../.vowen/scripts/paths.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

interface RatchetMockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  errorMessages: string[]
  failMessages: string[]
  findVowenConfig?: (() => VowenConfigLocation | undefined) | undefined
  infoMessages: string[]
  setCoverageFinalPath?: ((value: string | undefined) => void) | undefined
  setCoverageSummaryPath?: ((value: string | undefined) => void) | undefined
  setRepoRoot?: ((value: string | undefined) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.coverage-thresholds-ratchet.test.mocks')
const mockState: RatchetMockState = {
  debugCalls: [],
  errorMessages: [],
  failMessages: [],
  infoMessages: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/coverage-thresholds-are-ratcheted.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

const PATHS_WRAPPER_SOURCE = `
import * as realPaths from ${JSON.stringify(PATHS_URL)}
const state = globalThis[Symbol.for('vowen.coverage-thresholds-ratchet.test.mocks')]
export let REPO_ROOT = realPaths.REPO_ROOT
export let COVERAGE_FINAL_PATH = realPaths.COVERAGE_FINAL_PATH
export let COVERAGE_SUMMARY_PATH = realPaths.COVERAGE_SUMMARY_PATH
export function findVowenConfig(repoRoot = REPO_ROOT) {
  if (state.findVowenConfig) {
    return state.findVowenConfig()
  }
  return realPaths.findVowenConfig(repoRoot)
}
state.setRepoRoot = value => {
  REPO_ROOT = value ?? realPaths.REPO_ROOT
}
state.setCoverageFinalPath = value => {
  COVERAGE_FINAL_PATH = value ?? realPaths.COVERAGE_FINAL_PATH
}
state.setCoverageSummaryPath = value => {
  COVERAGE_SUMMARY_PATH = value ?? realPaths.COVERAGE_SUMMARY_PATH
}
`

const SCRIPT_OUTPUT_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.coverage-thresholds-ratchet.test.mocks')]
const logger = {
  info(msg) { state.infoMessages.push(msg) },
  log(msg) { state.infoMessages.push(msg) },
  warn(msg) { state.errorMessages.push(msg) },
  error(msg) { state.errorMessages.push(msg) },
  fail(msg) { state.failMessages.push(msg) },
}
export function getScriptLogger() {
  return logger
}
`

const DEBUG_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.coverage-thresholds-ratchet.test.mocks')]
export function debugNs(ns, ...args) {
  state.debugCalls.push({ ns, args })
}
`

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ratchet-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: PATHS_WRAPPER_SOURCE,
      }
    }
    if (url === 'mock:ratchet-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: SCRIPT_OUTPUT_WRAPPER_SOURCE,
      }
    }
    if (url === 'mock:ratchet-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: DEBUG_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  COVERAGE_FLOOR,
  FIX_MARGIN,
  RATCHET_BAND,
  belowFloor,
  main,
  ratchetConfigText,
  ratchetGroupConfigText,
  readConfiguredGroupThresholds,
  readConfiguredThresholds,
  readMeasuredTotals,
  staleGroupThresholds,
  staleThresholds,
} =
  await import('../../../../.vowen/scripts/check/coverage-thresholds-are-ratcheted.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.debugCalls = []
  mockState.errorMessages = []
  mockState.failMessages = []
  mockState.infoMessages = []
  mockState.findVowenConfig = undefined
  mockState.setRepoRoot?.(undefined)
  mockState.setCoverageFinalPath?.(undefined)
  mockState.setCoverageSummaryPath?.(undefined)
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeFinalEntry(
  coveredLines: number,
  totalLines: number,
): CoverageFileFinal {
  const s: Record<string, number> = {}
  const statementMap: CoverageFileFinal['statementMap'] = {}
  for (let line = 1; line <= totalLines; line += 1) {
    const id = String(line - 1)
    s[id] = line <= coveredLines ? 1 : 0
    statementMap[id] = {
      end: { column: 10, line },
      start: { column: 0, line },
    }
  }
  return {
    b: { '0': [1, 1] },
    f: { '0': 1 },
    s,
    statementMap,
  }
}

describe('belowFloor', () => {
  it('returns metrics below floor sorted by largest gap first', () => {
    const result = belowFloor({
      branches: 90,
      cumulativeCoverageThreshold: 96,
      functions: 95,
      lines: 88.4,
      statements: 92,
    })
    assert.deepEqual(result, [
      { gap: 6.6, metric: 'lines', threshold: 88.4 },
      { gap: 5, metric: 'branches', threshold: 90 },
      { gap: 3, metric: 'statements', threshold: 92 },
    ])
    assert.deepEqual(belowFloor({ lines: 90 }, { floor: 85 }), [])
    assert.equal(COVERAGE_FLOOR, 95)
    assert.equal(RATCHET_BAND, 1.5)
    assert.equal(FIX_MARGIN, 1)
  })
})

describe('readMeasuredTotals and readConfiguredThresholds', () => {
  it('parses valid summary totals and skips invalid payloads or non-finite entries', () => {
    assert.equal(readMeasuredTotals('{bad'), undefined)
    assert.equal(readMeasuredTotals('null'), undefined)
    assert.equal(readMeasuredTotals('{}'), undefined)
    assert.equal(readMeasuredTotals('{"total":null}'), undefined)

    const parsed = readMeasuredTotals(
      JSON.stringify({
        total: {
          branches: { pct: 91.5 },
          cumulativeCoverage: { pct: 93.2 },
          functions: null,
          lines: { pct: Number.NaN },
          statements: { pct: 94 },
        },
      }),
    )
    assert.deepEqual(parsed, {
      branches: 91.5,
      cumulativeCoverageThreshold: 93.2,
      statements: 94,
    })
  })

  it('parses configured cover thresholds and handles missing/invalid config shapes', () => {
    assert.equal(readConfiguredThresholds('{bad'), undefined)
    assert.equal(readConfiguredThresholds('null'), undefined)
    assert.equal(readConfiguredThresholds('{}'), undefined)
    assert.equal(readConfiguredThresholds('{"cover":{}}'), undefined)

    assert.deepEqual(
      readConfiguredThresholds(
        JSON.stringify({
          cover: { cumulativeCoverageThreshold: 90 },
        }),
      ),
      { cumulativeCoverageThreshold: 90 },
    )

    assert.deepEqual(
      readConfiguredThresholds(
        JSON.stringify({
          cover: {
            cumulativeCoverageThreshold: 91,
            thresholds: { branches: 85, lines: 'bad' },
          },
        }),
      ),
      { branches: 85, cumulativeCoverageThreshold: 91 },
    )
  })
})

describe('readConfiguredGroupThresholds, staleGroupThresholds, ratchetGroupConfigText', () => {
  it('reads groupThresholds safely', () => {
    assert.equal(readConfiguredGroupThresholds('{bad'), undefined)
    assert.equal(readConfiguredGroupThresholds('{}'), undefined)
    assert.equal(
      readConfiguredGroupThresholds('{"cover":{"groupThresholds":null}}'),
      undefined,
    )
    assert.deepEqual(
      readConfiguredGroupThresholds(
        JSON.stringify({
          cover: { groupThresholds: { 'src/**': { lines: 80 } } },
        }),
      ),
      { 'src/**': { lines: 80 } },
    )
  })

  it('computes stale group thresholds and rewrites group config text', () => {
    const measured = [
      {
        actual: { branches: 100, functions: 100, lines: 95, statements: 95 },
        files: ['src/a.mts'],
        pattern: 'src/**',
        totals: {
          branches: { covered: 2, total: 2 },
          functions: { covered: 1, total: 1 },
          lines: { covered: 19, total: 20 },
          statements: { covered: 19, total: 20 },
        },
      },
    ]
    const stale = staleGroupThresholds(measured, {
      'src/**': { lines: 80 },
    })
    assert.deepEqual(stale, [
      {
        measured: 95,
        metric: 'lines',
        pattern: 'src/**',
        ratcheted: 94,
        threshold: 80,
      },
    ])

    const configText = JSON.stringify({
      cover: { groupThresholds: { 'src/**': { lines: 80 } } },
    })
    assert.equal(ratchetGroupConfigText('{bad', stale), undefined)
    assert.equal(ratchetGroupConfigText('{}', stale), undefined)
    assert.equal(
      ratchetGroupConfigText(
        JSON.stringify({
          cover: { groupThresholds: { 'src/**': { lines: 81 } } },
        }),
        stale,
      ),
      undefined,
    )
    const updated = ratchetGroupConfigText(configText, stale)
    assert.ok(updated)
    assert.equal(JSON.parse(updated).cover.groupThresholds['src/**'].lines, 94)
  })
})

describe('staleThresholds and ratchetConfigText', () => {
  it('identifies only metrics exceeding threshold by more than band with upward ratchet', () => {
    const stale = staleThresholds(
      {
        branches: 90,
        cumulativeCoverageThreshold: 99.6,
        functions: 91.2,
        lines: 96,
      },
      {
        branches: 88,
        cumulativeCoverageThreshold: 98,
        functions: 90,
        statements: 85,
      },
    )
    assert.deepEqual(stale, [
      {
        measured: 90,
        metric: 'branches',
        ratcheted: 89,
        threshold: 88,
      },
    ])
  })

  it('rewrites threshold values in place or returns undefined when literal cannot be matched', () => {
    const text =
      '{\n  "cover": {\n    "thresholds": {\n      "branches": 88\n    }\n  }\n}\n'
    const updated = ratchetConfigText(text, [
      { measured: 90, metric: 'branches', ratcheted: 89, threshold: 88 },
    ])
    assert.match(updated ?? '', /"branches": 89/u)
    assert.equal(
      ratchetConfigText(text, [
        { measured: 90, metric: 'lines', ratcheted: 89, threshold: 88 },
      ]),
      undefined,
    )
  })
})

describe('main', () => {
  it('exits early when summary file, readable totals, config file, or thresholds are absent', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ratchet-early-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const summaryPath = path.join(tmpDir, 'coverage-summary.json')
    const configPath = path.join(tmpDir, 'vowen.json')

    mockState.setRepoRoot?.(tmpDir)
    mockState.setCoverageSummaryPath?.(summaryPath)
    mockState.setCoverageFinalPath?.(path.join(tmpDir, 'coverage-final.json'))

    // 1. No summary file
    await main()
    assert.equal(process.exitCode, originalExitCode)

    // 2. Unreadable summary totals
    writeFileSync(summaryPath, '{invalid')
    await main()
    assert.equal(process.exitCode, originalExitCode)

    // 3. Valid summary, no vowen.json
    writeFileSync(
      summaryPath,
      JSON.stringify({ total: { lines: { pct: 95 } } }),
    )
    mockState.findVowenConfig = () => undefined
    await main()
    assert.equal(process.exitCode, originalExitCode)

    // 4. Report-only config (no thresholds or groupThresholds)
    writeFileSync(configPath, JSON.stringify({ cover: {} }))
    mockState.findVowenConfig = () => ({ kind: 'root', path: configPath })
    await main()
    assert.equal(process.exitCode, originalExitCode)
  })

  it('logs below-floor info and passes when aggregate and group thresholds are current', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ratchet-clean-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const summaryPath = path.join(tmpDir, 'coverage-summary.json')
    const finalPath = path.join(tmpDir, 'coverage-final.json')
    const configPath = path.join(tmpDir, 'vowen.json')

    mockState.setRepoRoot?.(tmpDir)
    mockState.setCoverageSummaryPath?.(summaryPath)
    mockState.setCoverageFinalPath?.(finalPath)
    mockState.findVowenConfig = () => ({ kind: 'root', path: configPath })

    writeFileSync(
      summaryPath,
      JSON.stringify({ total: { lines: { pct: 91 } } }),
    )
    writeFileSync(
      configPath,
      JSON.stringify({
        cover: {
          groupThresholds: { 'src/**': { lines: 90 } },
          thresholds: { lines: 90 },
        },
      }),
    )

    // Without coverage-final.json on disk
    await main()
    assert.equal(mockState.infoMessages.length, 1)
    assert.match(mockState.infoMessages[0]!, /1 metric\(s\) under the 95% bar/u)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(process.exitCode, originalExitCode)
  })

  it('reports stale aggregate and group thresholds with exitCode 1 when --fix is absent', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ratchet-stale-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const summaryPath = path.join(tmpDir, 'coverage-summary.json')
    const finalPath = path.join(tmpDir, 'coverage-final.json')
    const configPath = path.join(tmpDir, 'vowen.json')
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true })

    mockState.setRepoRoot?.(tmpDir)
    mockState.setCoverageSummaryPath?.(summaryPath)
    mockState.setCoverageFinalPath?.(finalPath)
    mockState.findVowenConfig = () => ({ kind: 'root', path: configPath })

    writeFileSync(
      summaryPath,
      JSON.stringify({ total: { lines: { pct: 98 } } }),
    )
    writeFileSync(
      finalPath,
      JSON.stringify({
        [path.join(tmpDir, 'src/a.mts')]: makeFinalEntry(19, 20),
      }),
    )
    writeFileSync(
      configPath,
      JSON.stringify({
        cover: {
          groupThresholds: { 'src/**': { lines: 80 } },
          thresholds: { lines: 85 },
        },
      }),
    )

    process.argv = ['node', 'script.mts']
    await main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 2)
    assert.match(mockState.failMessages[0]!, /lines threshold is stale/u)
    assert.match(
      mockState.failMessages[1]!,
      /src\/\*\* lines threshold is stale/u,
    )
    assert.equal(mockState.errorMessages.length, 1)
  })

  it('rewrites stale aggregate and group thresholds with --fix, and handles rewrite failure', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ratchet-fix-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const summaryPath = path.join(tmpDir, 'coverage-summary.json')
    const finalPath = path.join(tmpDir, 'coverage-final.json')
    const configPath = path.join(tmpDir, 'vowen.json')
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true })

    mockState.setRepoRoot?.(tmpDir)
    mockState.setCoverageSummaryPath?.(summaryPath)
    mockState.setCoverageFinalPath?.(finalPath)
    mockState.findVowenConfig = () => ({ kind: 'root', path: configPath })

    writeFileSync(
      summaryPath,
      JSON.stringify({ total: { lines: { pct: 98 } } }),
    )
    writeFileSync(
      finalPath,
      JSON.stringify({
        [path.join(tmpDir, 'src/a.mts')]: makeFinalEntry(19, 20),
      }),
    )

    // 1. Both aggregate and group stale -> rewritten cleanly
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          cover: {
            groupThresholds: { 'src/**': { lines: 80 } },
            thresholds: { lines: 85 },
          },
        },
        null,
        2,
      ),
    )
    process.argv = ['node', 'script.mts', '--fix']
    await main()
    assert.equal(process.exitCode, originalExitCode)
    const updated = JSON.parse(readFileSync(configPath, 'utf8')) as {
      cover: {
        groupThresholds: Record<string, { lines: number }>
        thresholds: { lines: number }
      }
    }
    assert.equal(updated.cover.thresholds.lines, 97)
    assert.equal(updated.cover.groupThresholds['src/**']?.lines, 94)
    assert.equal(mockState.debugCalls.length, 2)

    // 2. Only aggregate stale -> rewritten without touching groupThresholds
    mockState.debugCalls = []
    writeFileSync(
      configPath,
      JSON.stringify({ cover: { thresholds: { lines: 85 } } }, null, 2),
    )
    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(
      JSON.parse(readFileSync(configPath, 'utf8')).cover.thresholds.lines,
      97,
    )

    // 3. Only group stale -> rewritten without touching aggregate
    mockState.debugCalls = []
    writeFileSync(
      configPath,
      JSON.stringify(
        { cover: { groupThresholds: { 'src/**': { lines: 80 } } } },
        null,
        2,
      ),
    )
    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(
      JSON.parse(readFileSync(configPath, 'utf8')).cover.groupThresholds[
        'src/**'
      ].lines,
      94,
    )

    // 4. Unrewritable aggregate literal (8.5e1 vs parsed 85) -> fails loud and sets exitCode = 1
    mockState.failMessages = []
    writeFileSync(
      configPath,
      '{\n  "cover": {\n    "thresholds": {\n      "lines": 8.5e1\n    }\n  }\n}\n',
    )
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(
      mockState.failMessages[0]!,
      /could not locate a threshold line to rewrite/u,
    )
  })
})
