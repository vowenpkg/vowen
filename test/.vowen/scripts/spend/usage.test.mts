import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { LedgerReport } from '../../../../.vowen/scripts/spend/ledger-report.mts'

interface UsageMockState {
  buildCalls: Array<Record<string, unknown>>
  buildImpl: (options?: Record<string, unknown>) => Promise<LedgerReport>
  formatCalls: LedgerReport[]
  formatImpl: (report: LedgerReport) => string
  runMainCalls: Array<{
    fn: () => Promise<void> | void
    meta: { describe: string; help: string; json: string }
  }>
  writes: string[]
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/spend/usage.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.spendUsageMocks')

function defaultReport(): LedgerReport {
  return {
    billingType: 'subscription',
    billsMarginalMoney: false,
    harness: 'claude',
    rows: [],
    seatTier: 'max',
    windowDays: 30,
  }
}

const state: UsageMockState = {
  buildCalls: [],
  buildImpl: async () => defaultReport(),
  formatCalls: [],
  formatImpl: () => 'formatted ledger report',
  runMainCalls: [],
  writes: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const LOGGER_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendUsageMocks')]
export function getDefaultLogger() {
  return {
    write(message) {
      state.writes.push(String(message))
    },
  }
}
`)

const LEDGER_REPORT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendUsageMocks')]
export async function buildLedgerReport(options) {
  state.buildCalls.push(options)
  return await state.buildImpl(options)
}
export function formatLedgerReport(report) {
  state.formatCalls.push(report)
  return state.formatImpl(report)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendUsageMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === './ledger-report.mts') {
        return { shortCircuit: true, url: LEDGER_REPORT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { main, SCRIPT_META } =
  await import('../../../../.vowen/scripts/spend/usage.mts')

function resetState(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
  setArgv(argv)
  state.buildCalls.length = 0
  state.buildImpl = async () => defaultReport()
  state.formatCalls.length = 0
  state.formatImpl = () => 'formatted ledger report'
  state.writes.length = 0
}

function setArgv(argv: string[] = []): void {
  process.argv = ['node', path.resolve(SCRIPT_PATH), ...argv]
  process.exitCode = undefined
  state.buildCalls.length = 0
}

test('entrypoint guard registers main with SCRIPT_META and delegates invocation', async t => {
  resetState(t)
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.deepEqual(entry.meta, SCRIPT_META)
  await entry.fn()
  assert.deepEqual(state.buildCalls, [{ harness: undefined, windowDays: 30 }])
  assert.equal(state.formatCalls.length, 1)
  assert.deepEqual(state.writes, ['formatted ledger report\n'])
  assert.equal(process.exitCode, undefined)
})

test('main accepts supported --harness values and rejects unsupported ones', async t => {
  resetState(t)
  for (const harness of ['codex', 'claude', 'unknown'] as const) {
    setArgv(['--harness', harness])
    await main()
    assert.deepEqual(state.buildCalls, [{ harness, windowDays: 30 }])
  }

  setArgv(['--harness', 'invalid'])
  await assert.rejects(() => main(), /Spend context is invalid.*--harness/u)
})

test('main accepts valid positive integer --days and rejects invalid values', async t => {
  resetState(t, ['--days', '7'])
  await main()
  assert.deepEqual(state.buildCalls, [{ harness: undefined, windowDays: 7 }])

  for (const argv of [
    ['--days', '0'],
    ['--days=-2'],
    ['--days', '1.5'],
    ['--days', 'abc'],
  ]) {
    setArgv(argv)
    await assert.rejects(() => main(), /Spend window is invalid.*--days/u)
  }
})

test('main emits JSON when --json is passed', async t => {
  resetState(t, ['--json'])
  const report = defaultReport()
  state.buildImpl = async () => report
  await main()
  assert.equal(state.formatCalls.length, 0)
  assert.deepEqual(state.writes, [`${JSON.stringify(report)}\n`])
})

test('main sets exitCode 1 when codex quota report has an error', async t => {
  resetState(t, ['--harness', 'codex'])
  state.buildImpl = async () => ({
    ...defaultReport(),
    codex: {
      buckets: [],
      error: 'token expired',
      planType: undefined,
      source: 'codex-api',
    },
    harness: 'codex',
  })
  await main()
  assert.equal(process.exitCode, 1)
})

test('main leaves exitCode unset when codex quota report succeeds', async t => {
  resetState(t, ['--harness', 'codex'])
  state.buildImpl = async () => ({
    ...defaultReport(),
    codex: {
      buckets: [],
      error: undefined,
      planType: 'plus',
      source: 'codex-api',
    },
    harness: 'codex',
  })
  await main()
  assert.equal(process.exitCode, undefined)
})
