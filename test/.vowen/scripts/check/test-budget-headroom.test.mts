import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface BudgetHeadroomMockState {
  errors: string[]
  isMain: boolean
  logs: string[]
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.testBudgetHeadroom')
const state: BudgetHeadroomMockState = {
  errors: [],
  isMain: true,
  logs: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/test-budget-headroom.mts'),
).href
const UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:tbh-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tbh-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tbh-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tbh-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            errorMessage,
            getDefaultFormatting,
            stringifyWithFormatting,
          } from ${JSON.stringify(UTILS_URL)}
          const s = globalThis[Symbol.for('vowen.test.testBudgetHeadroom')]
          export function getDefaultLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.errors.push(msg),
              log: msg => s.logs.push(msg),
              step: msg => s.logs.push(msg),
              substep: msg => s.errors.push(msg),
              warn: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:tbh-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testBudgetHeadroom')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tbh-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testBudgetHeadroom')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { formatTestBudgetHeadroom, main, parseTestBudgetHeadroomArgs } =
  await import('../../../../.vowen/scripts/check/test-budget-headroom.mts')
const { assessTestBudgetHeadroom } =
  await import('../../../../.vowen/scripts/test/budget/headroom.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-budget-headroom-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function buildValidReport(elapsedTimes: number[]): Record<string, unknown> {
  const revision = 'a'.repeat(40)
  const runtime = {
    arch: 'arm64',
    executable: '/usr/local/bin/node',
    node: 'v24.0.0',
    platform: 'darwin',
    v8: '13.0',
  }
  const sourceState = {
    complete: true,
    digest: 'digest-abc123',
    revision,
  }
  return {
    cwd: '/tmp/vowen-headroom-repo',
    diagnostic: true,
    exitCode: 0,
    gateEvidence: false,
    mode: 'timing',
    profilingEnabled: false,
    requestedCommand: ['node', 'test.mjs'],
    requestedRuns: elapsedTimes.length,
    revision,
    runs: elapsedTimes.map((elapsedMs, index) => ({
      childExitCode: 0,
      childSignal: null,
      diagnostics: [],
      directory: `run-${index + 1}`,
      elapsedMs,
      executedCommand: ['/usr/local/bin/node', 'test.mjs'],
      exitCode: 0,
      profiles: [],
      profilingArguments: [],
      profilingNodeOptions: [],
      profilingPreload: undefined,
      runtime,
      vitestWorkerProfiles: 0,
      workerProfiles: 0,
    })),
    runtime,
    sourceStateAfter: sourceState,
    sourceStateBefore: sourceState,
    timingScope: 'command-wall-time',
    version: 2,
    worktreeDirty: false,
  }
}

describe('test-budget-headroom', () => {
  const originalArgv = process.argv

  afterEach(() => {
    process.argv = originalArgv
    state.errors = []
    state.logs = []
  })

  it('registers entrypoint with native json ScriptMeta', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')
  })

  it('parseTestBudgetHeadroomArgs parses short and long flags and validates required options', () => {
    const parsed = parseTestBudgetHeadroomArgs([
      '-r',
      '/tmp/report.json',
      '--budget',
      '2s',
      '--json',
    ])
    assert.equal(parsed.report, '/tmp/report.json')
    assert.equal(parsed.budgetMs, 2000)
    assert.equal(parsed.json, true)
    assert.equal(Object.getPrototypeOf(parsed), null)

    const defaultJson = parseTestBudgetHeadroomArgs([
      '--report',
      '/tmp/other.json',
      '--budget',
      '500ms',
    ])
    assert.equal(defaultJson.json, false)
    assert.equal(defaultJson.budgetMs, 500)

    assert.throws(
      () => parseTestBudgetHeadroomArgs(['--budget', '1s']),
      /Provide --report and a positive --budget duration\./,
    )
    assert.throws(
      () => parseTestBudgetHeadroomArgs(['--report', '/tmp/r.json']),
      /--budget needs a positive duration/,
    )
  })

  it('formatTestBudgetHeadroom formats headroom, exceeded budget, and missing statistics', () => {
    const report = buildValidReport([
      100, 102, 98, 101, 99, 103, 100, 101, 102, 104,
    ])

    const okResult = assessTestBudgetHeadroom(report, 500)
    const okFormatted = formatTestBudgetHeadroom(okResult)
    assert.match(okFormatted, /test-budget-headroom: estimated-headroom/)
    assert.match(okFormatted, /Runs: 10\./)
    assert.doesNotMatch(
      okFormatted,
      /An observed run reached or exceeded this budget\./,
    )

    const riskResult = assessTestBudgetHeadroom(report, 104)
    const riskFormatted = formatTestBudgetHeadroom(riskResult)
    assert.match(riskFormatted, /test-budget-headroom: measured-risk/)
    assert.match(
      riskFormatted,
      /An observed run reached or exceeded this budget\./,
    )

    const insufficientResult = assessTestBudgetHeadroom({}, 500)
    const insufficientFormatted = formatTestBudgetHeadroom(insufficientResult)
    assert.match(
      insufficientFormatted,
      /test-budget-headroom: insufficient-evidence/,
    )
    assert.doesNotMatch(insufficientFormatted, /Runs:/)
  })

  it('main returns exit codes 0, 1, and 2 across human, json, argv, and error paths', t => {
    const dir = makeTempDir(t)
    const reportPath = path.join(dir, 'report.json')
    writeFileSync(
      reportPath,
      JSON.stringify(
        buildValidReport([100, 102, 98, 101, 99, 103, 100, 101, 102, 104]),
      ),
      'utf8',
    )

    const okCode = main({ args: ['--report', reportPath, '--budget', '500ms'] })
    assert.equal(okCode, 0)
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0]!, /test-budget-headroom: estimated-headroom/)

    state.logs = []
    process.argv = [
      'node',
      'script.mts',
      '--report',
      reportPath,
      '--budget',
      '104ms',
      '--json',
    ]
    const riskCode = state.runMainCalls[0]!.fn()
    assert.equal(riskCode, 1)
    assert.equal(state.logs.length, 1)
    const parsedJson = JSON.parse(state.logs[0]!) as {
      exitCode: number
      status: string
    }
    assert.equal(parsedJson.status, 'measured-risk')
    assert.equal(parsedJson.exitCode, 1)

    const missingCode = main({
      args: ['--report', path.join(dir, 'missing.json'), '--budget', '1s'],
    })
    assert.equal(missingCode, 2)
    assert.equal(state.errors.length, 1)
    assert.match(
      state.errors[0]!,
      /test-budget-headroom: insufficient-evidence/,
    )
  })
})
