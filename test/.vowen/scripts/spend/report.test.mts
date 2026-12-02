import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const REPORT_PATH = path.join(SCRIPTS_DIR, 'spend/report.mts')
const REPORT_URL = pathToFileURL(REPORT_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'spend-report-test-'))
const defaultTarget = path.join(tempRoot, 'reports/spend-report/index.html')

const MOCK_KEY = Symbol.for('vowen.spend.report.test.mocks')
const mockState = {
  buildLedgerReportImpl: async (opts: {
    harness?: string
    windowDays?: number
  }) => ({
    billingType: undefined,
    billsMarginalMoney: undefined,
    codex:
      opts.harness === 'codex' ? { error: undefined, ok: true } : undefined,
    harness: opts.harness ?? 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: opts.windowDays ?? 30,
  }),
  ensureReportsServerImpl: async () => true,
  formatLedgerReportImpl: (report: { harness?: string }) =>
    `Ledger<${report.harness ?? 'unknown'}> & "quoted"`,
  livePickerRowsImpl: async (provider: string) => [
    { label: `${provider}-model`, value: `${provider}:model` },
  ],
  loadPricingImpl: (): {
    currency: string
    schemaVersion: number
    services?: Record<string, { models?: unknown; multipliers?: unknown }>
    unit: string
  } => ({
    currency: 'USD',
    schemaVersion: 2,
    services: {
      anthropic: {
        models: { 'claude-opus-5': { inputPerMtok: 5, outputPerMtok: 25 } },
        multipliers: { cacheRead: 0.1 },
      },
    },
    unit: 'per-Mtok',
  }),
  logs: [] as LogEntry[],
  mkdirImpl: async (_dir: string, _opts?: unknown) => undefined,
  readBudgetConfigImpl: async () => undefined as unknown,
  renderSpendReportHtmlImpl: (cfg: unknown) =>
    `<html>claude:${JSON.stringify(cfg)}</html>`,
  reportHrefImpl: (target: string) =>
    `http://127.0.0.1:4173/${path.basename(target)}`,
  scanUsageImpl: async (_fromMs: number, _toMs: number) => ({
    dailyUsd: new Map(),
    projects: new Map(),
  }),
  scriptArgs: [] as string[],
  spawnCalls: [] as Array<{ cmd: string; args: string[]; opts: unknown }>,
  spawnImpl: async (_cmd: string, _args: string[], _opts: unknown) => ({
    code: 0,
  }),
  spendReportPathImpl: () => defaultTarget,
  summarizeSpendImpl: (_scan: unknown, _pricing: unknown) => ({
    pricedUsd: 12.34,
  }),
  writeFileCalls: [] as Array<{ path: string; data: string; enc: string }>,
  writeFileImpl: async (filePath: string, data: string, enc: string) => {
    mockState.writeFileCalls.push({ data, enc, path: filePath })
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SCRIPT_OUTPUT_URL = 'mock:spend-report-script-output'
const MOCK_FS_PROMISES_URL = 'mock:spend-report-fs-promises'
const MOCK_SPAWN_URL = 'mock:spend-report-spawn'
const MOCK_CLAUDE_USAGE_URL = 'mock:spend-report-claude-usage'
const MOCK_HTML_URL = 'mock:spend-report-html'
const MOCK_MODEL_CHOICES_URL = 'mock:spend-report-model-choices'
const MOCK_REPORT_URL_HELPER = 'mock:spend-report-url'
const MOCK_REPORT_PATH_HELPER = 'mock:spend-report-path'
const MOCK_SERVE_REPORTS_URL = 'mock:spend-report-serve'
const MOCK_PRICING_URL = 'mock:spend-report-pricing'
const MOCK_SUMMARIZE_URL = 'mock:spend-report-summarize'
const MOCK_LEDGER_URL = 'mock:spend-report-ledger'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_SCRIPT_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function getScriptLogger() {
  return {
    info: message => state.logs.push({ level: 'info', message }),
    log: message => state.logs.push({ level: 'log', message }),
    warn: message => state.logs.push({ level: 'warn', message }),
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
    success: message => state.logs.push({ level: 'success', message }),
  }
}
`,
  ],
  [
    MOCK_FS_PROMISES_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function mkdir(dir, opts) {
  return await state.mkdirImpl(dir, opts)
}
export async function writeFile(filePath, data, enc) {
  return await state.writeFileImpl(filePath, data, enc)
}
`,
  ],
  [
    MOCK_SPAWN_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function spawn(cmd, args, opts) {
  state.spawnCalls.push({ cmd, args, opts })
  return await state.spawnImpl(cmd, args, opts)
}
`,
  ],
  [
    MOCK_CLAUDE_USAGE_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function scanUsage(fromMs, toMs) {
  return await state.scanUsageImpl(fromMs, toMs)
}
export async function readBudgetConfig() {
  return await state.readBudgetConfigImpl()
}
`,
  ],
  [
    MOCK_HTML_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export { escapeHtml } from '${scriptUrl('spend/report/html.mts')}'
export function renderSpendReportHtml(cfg) {
  return state.renderSpendReportHtmlImpl(cfg)
}
`,
  ],
  [
    MOCK_MODEL_CHOICES_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function livePickerRowsFor(provider) {
  return await state.livePickerRowsImpl(provider)
}
`,
  ],
  [
    MOCK_REPORT_URL_HELPER,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export function reportHref(target) {
  return state.reportHrefImpl(target)
}
`,
  ],
  [
    MOCK_REPORT_PATH_HELPER,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export function spendReportPath() {
  return state.spendReportPathImpl()
}
`,
  ],
  [
    MOCK_SERVE_REPORTS_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function ensureReportsServer() {
  return await state.ensureReportsServerImpl()
}
`,
  ],
  [
    MOCK_PRICING_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export function loadPricing() {
  return state.loadPricingImpl()
}
`,
  ],
  [
    MOCK_SUMMARIZE_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export function summarizeSpend(scan, pricing) {
  return state.summarizeSpendImpl(scan, pricing)
}
`,
  ],
  [
    MOCK_LEDGER_URL,
    `
const state = globalThis[Symbol.for('vowen.spend.report.test.mocks')]
export async function buildLedgerReport(opts) {
  return await state.buildLedgerReportImpl(opts)
}
export function formatLedgerReport(report) {
  return state.formatLedgerReportImpl(report)
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REPORT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_SCRIPT_OUTPUT_URL }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: MOCK_FS_PROMISES_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_SPAWN_URL }
      }
      if (specifier === './claude-usage.mts') {
        return { shortCircuit: true, url: MOCK_CLAUDE_USAGE_URL }
      }
      if (specifier === './report/html.mts') {
        return { shortCircuit: true, url: MOCK_HTML_URL }
      }
      if (specifier === '../ai/model-choices.mts') {
        return { shortCircuit: true, url: MOCK_MODEL_CHOICES_URL }
      }
      if (specifier === '../reports/url.mts') {
        return { shortCircuit: true, url: MOCK_REPORT_URL_HELPER }
      }
      if (specifier === './report/path.mts') {
        return { shortCircuit: true, url: MOCK_REPORT_PATH_HELPER }
      }
      if (specifier === '../serve/reports.mts') {
        return { shortCircuit: true, url: MOCK_SERVE_REPORTS_URL }
      }
      if (specifier === '../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: MOCK_PRICING_URL }
      }
      if (specifier === '../report-claude-usage.mts') {
        return { shortCircuit: true, url: MOCK_SUMMARIZE_URL }
      }
      if (specifier === './ledger-report.mts') {
        return { shortCircuit: true, url: MOCK_LEDGER_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const reportMod = await import('../../../../.vowen/scripts/spend/report.mts')

function resetMocks(): void {
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.writeFileCalls.length = 0
  mockState.scriptArgs = []
  mockState.ensureReportsServerImpl = async () => true
  mockState.mkdirImpl = async () => undefined
  mockState.writeFileImpl = async (
    filePath: string,
    data: string,
    enc: string,
  ) => {
    mockState.writeFileCalls.push({ data, enc, path: filePath })
  }
  mockState.spawnImpl = async () => ({ code: 0 })
  mockState.spendReportPathImpl = () => defaultTarget
  mockState.loadPricingImpl = () => ({
    currency: 'USD',
    schemaVersion: 2,
    services: {
      anthropic: {
        models: { 'claude-opus-5': { inputPerMtok: 5, outputPerMtok: 25 } },
        multipliers: { cacheRead: 0.1 },
      },
    },
    unit: 'per-Mtok',
  })
  mockState.buildLedgerReportImpl = async opts => ({
    billingType: undefined,
    billsMarginalMoney: undefined,
    codex:
      opts.harness === 'codex' ? { error: undefined, ok: true } : undefined,
    harness: opts.harness ?? 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: opts.windowDays ?? 30,
  })
}

test('reportWindow computes window ending at nowMs with minimum 1 day', () => {
  const now = 1_700_000_000_000
  assert.deepEqual(reportMod.reportWindow(now, 7), {
    fromMs: now - 7 * 86_400_000,
    toMs: now,
  })
  assert.deepEqual(reportMod.reportWindow(now, 0), {
    fromMs: now - 86_400_000,
    toMs: now,
  })
})

test('buildPickerGroups gathers live choices for all gauge providers', async () => {
  resetMocks()
  const groups = await reportMod.buildPickerGroups()
  assert.deepEqual(
    groups.map(g => ({ name: g.name, title: g.title })),
    [
      { name: 'fireworks-ai', title: 'fw' },
      { name: 'openai', title: 'codex' },
      { name: 'synthetic', title: 'syn' },
    ],
  )
  assert.equal(groups[0]?.choices[0]?.label, 'fireworks-ai-model')
})

test('renderAccountSpendReportHtml escapes formatted ledger report', () => {
  resetMocks()
  const html = reportMod.renderAccountSpendReportHtml({
    billingType: undefined,
    billsMarginalMoney: undefined,
    harness: 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: 30,
  })
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /Ledger&lt;codex&gt; &amp; &quot;quoted&quot;/)
})

test('buildAccountSpendDocument handles codex, unknown, and claude harnesses', async () => {
  resetMocks()
  const nowMs = Date.UTC(2026, 4, 15)

  // Codex success
  const codexOk = await reportMod.buildAccountSpendDocument({
    days: 14,
    harness: 'codex',
    nowMs,
  })
  assert.equal(codexOk.failed, false)
  assert.match(codexOk.html, /Ledger&lt;codex&gt;/)

  // Codex with error
  mockState.buildLedgerReportImpl = async () => ({
    billingType: undefined,
    billsMarginalMoney: undefined,
    codex: { error: 'token expired' },
    harness: 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: 14,
  })
  const codexErr = await reportMod.buildAccountSpendDocument({
    days: 14,
    harness: 'codex',
    nowMs,
  })
  assert.equal(codexErr.failed, true)

  // Unknown harness
  const unknownDoc = await reportMod.buildAccountSpendDocument({
    days: 7,
    harness: 'unknown',
    nowMs,
  })
  assert.equal(unknownDoc.failed, true)

  // Claude harness with anthropic pricing
  const claudeDoc = await reportMod.buildAccountSpendDocument({
    days: 30,
    harness: 'claude',
    nowMs,
  })
  assert.equal(claudeDoc.failed, false)
  assert.match(claudeDoc.html, /"usd":12\.34/)

  // Claude harness when pricing.services is missing
  mockState.loadPricingImpl = () => ({
    currency: 'USD',
    schemaVersion: 2,
    unit: 'per-Mtok',
  })
  const claudeNoPricing = await reportMod.buildAccountSpendDocument({
    days: 30,
    harness: 'claude',
    nowMs,
  })
  assert.equal(claudeNoPricing.failed, false)
  assert.match(claudeNoPricing.html, /"models":\{\},"multipliers":\{\}/)
})

test('main handles --print, disk write, served vs file fallback, --open, and errors', async () => {
  // 1. --print with --days and --harness codex
  resetMocks()
  mockState.scriptArgs = ['--harness', 'codex', '--days', '7', '--print']
  assert.equal(await reportMod.main(), 0)
  assert.equal(mockState.writeFileCalls.length, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(mockState.logs[0]?.message ?? '', /Ledger&lt;codex&gt;/)

  // 2. Write to disk, server running, --open succeeds, invalid --days falls back to DEFAULT_DAYS
  resetMocks()
  mockState.scriptArgs = ['--harness', 'claude', '--days', '0', '--open']
  assert.equal(await reportMod.main(), 0)
  assert.equal(mockState.writeFileCalls.length, 1)
  assert.equal(mockState.writeFileCalls[0]?.path, defaultTarget)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.cmd, 'open')
  assert.equal(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes(defaultTarget),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'log' && l.message.startsWith('http://127.0.0.1:4173/'),
    ),
    true,
  )

  // 3. Server fails (falls back to file://) and --open fails with warning
  resetMocks()
  mockState.scriptArgs = ['--harness', 'codex', '--open']
  mockState.ensureReportsServerImpl = async () => false
  mockState.spawnImpl = async () => {
    throw new Error('no browser')
  }
  assert.equal(await reportMod.main(), 0)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('falling back to the file path'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'log' && l.message.startsWith('file://'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('could not open'),
    ),
    true,
  )

  // 4. buildAccountSpendDocument failure returns 1
  resetMocks()
  mockState.scriptArgs = ['--harness', 'codex']
  mockState.buildLedgerReportImpl = async () => {
    throw new Error('boom')
  }
  assert.equal(await reportMod.main(), 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Could not render'),
    ),
    true,
  )

  // 5. writeFile failure returns 1
  resetMocks()
  mockState.scriptArgs = ['--harness', 'codex']
  mockState.writeFileImpl = async () => {
    throw new Error('disk full')
  }
  assert.equal(await reportMod.main(), 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Could not write'),
    ),
    true,
  )
})

test('CLI entrypoint handles --describe, --help, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spend-report-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const ledgerMockPath = path.join(dir, 'ledger-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    ledgerMockPath,
    `export async function buildLedgerReport(opts) {
  return {
    billingType: undefined,
    billsMarginalMoney: undefined,
    codex: { error: undefined },
    harness: opts?.harness ?? 'codex',
    rows: [],
    seatTier: undefined,
    windowDays: opts?.windowDays ?? 30,
  }
}
export function formatLedgerReport(report) {
  return 'cli-ledger-' + (report.harness ?? 'unknown')
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(REPORT_URL)}
const ledgerMockUrl = ${JSON.stringify(pathToFileURL(ledgerMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === './ledger-report.mts') {
      return { shortCircuit: true, url: ledgerMockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, REPORT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'report.mts')
  assert.match(manifest.description, /HTML file/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, REPORT_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/spend\/report\.mts/,
  )

  const printRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, REPORT_PATH, '--harness', 'codex', '--print'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(printRun.status, 0, printRun.stderr)
  assert.match(printRun.stdout, /cli-ledger-codex/)
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})
