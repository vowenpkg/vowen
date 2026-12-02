import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { AvailabilityTable } from '../../../../.vowen/scripts/ai/provider/availability.mts'
import type {
  BudgetConfig,
  UsageScan,
} from '../../../../.vowen/scripts/spend/claude-usage.mts'
import type { ProviderSpend } from '../../../../.vowen/scripts/spend/offload.mts'
import type { SpendSnapshot } from '../../../../.vowen/scripts/statusline/snapshot.mts'

interface StatuslineMockState {
  availabilityTable: AvailabilityTable | undefined
  claudeSettingsPath: string
  readBudgetConfig: () => Promise<BudgetConfig | undefined>
  readOffloadSpend: (windows: {
    monthFromMs: number
    nowMs: number
  }) => Promise<ProviderSpend[]>
  readStatuslinePayload: () => Promise<Record<string, unknown> | undefined>
  runMainCalls: Array<{
    fn: () => Promise<number> | number | void
    meta: { describe: string; help: string; json: string }
  }>
  scanUsage: (fromMs: number, toMs: number) => Promise<UsageScan>
  spendReportPath: string
  writtenLines: string[]
}

const SUITE_TMP_DIR = mkdtempSync(path.join(os.tmpdir(), 'vowen-spend-sl-'))
const VOWEN_CACHE_DIR = path.join(SUITE_TMP_DIR, 'vowen-cache')
const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/spend/statusline.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const CLAUDE_USAGE_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/spend/claude-usage.mts',
      import.meta.url,
    ),
  ),
).href
const REPORT_PATH_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/spend/report/path.mts',
      import.meta.url,
    ),
  ),
).href
const MOCK_SYMBOL = Symbol.for('vowen.test.spendStatuslineMocks')

function emptyScan(): UsageScan {
  return {
    byDay: new Map(),
    byModel: new Map(),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 0,
    },
    filesScanned: 0,
    totals: {
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      input: 0,
      output: 0,
      requests: 0,
    },
  }
}

const state: StatuslineMockState = {
  availabilityTable: undefined,
  claudeSettingsPath: path.join(SUITE_TMP_DIR, 'missing-settings.json'),
  readBudgetConfig: async () => undefined,
  readOffloadSpend: async () => [],
  readStatuslinePayload: async () => undefined,
  runMainCalls: [],
  scanUsage: async () => emptyScan(),
  spendReportPath: path.join(SUITE_TMP_DIR, 'missing-report.html'),
  writtenLines: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
export const VOWEN_CACHE_DIR = ${JSON.stringify(VOWEN_CACHE_DIR)}
`)

const OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export function writeStatusline(line) {
  state.writtenLines.push(String(line))
}
`)

const CLAUDE_MODEL_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export function claudeSettingsPath() {
  return state.claudeSettingsPath
}
`)

const CLAUDE_USAGE_MOCK_URL = inlineModule(`
import { anthropicBilledScan } from ${JSON.stringify(CLAUDE_USAGE_URL)}
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export { anthropicBilledScan }
export async function readBudgetConfig() {
  return await state.readBudgetConfig()
}
export async function scanUsage(fromMs, toMs) {
  return await state.scanUsage(fromMs, toMs)
}
`)

const OFFLOAD_READ_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export async function readOffloadSpend(windows) {
  return await state.readOffloadSpend(windows)
}
`)

const AVAILABILITY_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export function readAvailabilityTable() {
  return state.availabilityTable
}
`)

const REPORT_PATH_MOCK_URL = inlineModule(`
import * as real from ${JSON.stringify(REPORT_PATH_URL)}
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export const osc8Href = real.osc8Href
export const osc8Link = real.osc8Link
export function spendReportPath() {
  return state.spendReportPath
}
`)

const PAYLOAD_MOCK_URL = inlineModule(`
export const STDIN_TIMEOUT_MS = 250
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export async function readStatuslinePayload() {
  return await state.readStatuslinePayload()
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.spendStatuslineMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../statusline/output.mts') {
        return { shortCircuit: true, url: OUTPUT_MOCK_URL }
      }
      if (specifier === '../ai/claude-model.mts') {
        return { shortCircuit: true, url: CLAUDE_MODEL_MOCK_URL }
      }
      if (specifier === './claude-usage.mts') {
        return { shortCircuit: true, url: CLAUDE_USAGE_MOCK_URL }
      }
      if (specifier === './offload-read.mts') {
        return { shortCircuit: true, url: OFFLOAD_READ_MOCK_URL }
      }
      if (specifier === '../ai/provider-availability.mts') {
        return { shortCircuit: true, url: AVAILABILITY_MOCK_URL }
      }
      if (specifier === './report/path.mts') {
        return { shortCircuit: true, url: REPORT_PATH_MOCK_URL }
      }
      if (specifier === '../statusline/payload.mts') {
        return { shortCircuit: true, url: PAYLOAD_MOCK_URL }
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
  rmSync(SUITE_TMP_DIR, { force: true, recursive: true })
})

const mod = await import('../../../../.vowen/scripts/spend/statusline.mts')

function makeTempDir(t: test.TestContext, prefix = 'vowen-sl-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function makeBudget(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    ceiling: { daily: 20, monthly: 400 },
    emergencyPerGrant: 10,
    emergencyReserve: 50,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: 15, monthly: 300 },
    target: { daily: 10, monthly: 200 },
    warnEveryPct: 5,
    ...overrides,
  }
}

function resetMainState(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevNoColor = process.env['NO_COLOR']
  const prevTerm = process.env['TERM']
  const prevPrimary = process.env['AI_BALANCER_PRIMARY_PROVIDER']
  const prevBaseUrl = process.env['ANTHROPIC_BASE_URL']
  t.after(() => {
    process.argv = prevArgv
    if (prevNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = prevNoColor
    }
    if (prevTerm === undefined) {
      delete process.env['TERM']
    } else {
      process.env['TERM'] = prevTerm
    }
    if (prevPrimary === undefined) {
      delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
    } else {
      process.env['AI_BALANCER_PRIMARY_PROVIDER'] = prevPrimary
    }
    if (prevBaseUrl === undefined) {
      delete process.env['ANTHROPIC_BASE_URL']
    } else {
      process.env['ANTHROPIC_BASE_URL'] = prevBaseUrl
    }
    rmSync(mod.SPEND_CACHE_DIR, { force: true, recursive: true })
  })
  rmSync(mod.SPEND_CACHE_DIR, { force: true, recursive: true })
  process.argv = ['node', path.resolve(SCRIPT_PATH), ...argv]
  delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
  delete process.env['ANTHROPIC_BASE_URL']
  state.availabilityTable = undefined
  state.claudeSettingsPath = path.join(SUITE_TMP_DIR, 'missing-settings.json')
  state.readBudgetConfig = async () => undefined
  state.readOffloadSpend = async () => []
  state.readStatuslinePayload = async () => undefined
  state.scanUsage = async () => emptyScan()
  state.spendReportPath = path.join(SUITE_TMP_DIR, 'missing-report.html')
  state.writtenLines.length = 0
}

test('entrypoint guard registers main with ScriptMeta and invokes main', async t => {
  resetMainState(t)
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'native')
  assert.match(entry.meta.help, /--measure/u)
  const code = await entry.fn()
  assert.equal(code, 0)
  assert.equal(state.writtenLines.length, 1)
})

test('colorIsEnabled respects NO_COLOR, TERM=dumb, and default env', t => {
  assert.equal(mod.colorIsEnabled({}), true)
  assert.equal(mod.colorIsEnabled({ NO_COLOR: '1' }), false)
  assert.equal(mod.colorIsEnabled({ TERM: 'dumb' }), false)

  const prevNoColor = process.env['NO_COLOR']
  const prevTerm = process.env['TERM']
  t.after(() => {
    if (prevNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = prevNoColor
    }
    if (prevTerm === undefined) {
      delete process.env['TERM']
    } else {
      process.env['TERM'] = prevTerm
    }
  })
  delete process.env['NO_COLOR']
  process.env['TERM'] = 'xterm-256color'
  assert.equal(mod.colorIsEnabled(), true)
})

test('seatModelLabel handles parked and active seats', () => {
  assert.equal(
    mod.seatModelLabel({
      defaultModelId: 'claude-sonnet-4-6',
      parked: true,
      trackedModel: 'Opus 4.5',
    }),
    'Opus 4.5',
  )
  assert.equal(
    mod.seatModelLabel({
      defaultModelId: 'claude-sonnet-4-6',
      parked: true,
    }),
    'Sonnet 4.6',
  )
  assert.equal(mod.seatModelLabel({ parked: true }), undefined)
  assert.equal(
    mod.seatModelLabel({
      parked: false,
      settingsModel: 'Haiku',
      trackedModel: 'Opus',
    }),
    'Haiku',
  )
  assert.equal(mod.seatModelLabel({ parked: false }), undefined)
})

test('readSeatModelRecord and writeSeatModelRecord handle missing, malformed, unchanged, and updated records', async t => {
  const dir = makeTempDir(t)
  assert.equal(await mod.readSeatModelRecord(dir), undefined)

  const recordPath = path.join(dir, mod.SEAT_MODEL_RECORD_NAME)
  writeFileSync(recordPath, '{not json', 'utf8')
  assert.equal(await mod.readSeatModelRecord(dir), undefined)

  writeFileSync(recordPath, 'null', 'utf8')
  assert.equal(await mod.readSeatModelRecord(dir), undefined)

  writeFileSync(recordPath, JSON.stringify({ atMs: 10, model: '' }), 'utf8')
  assert.equal(await mod.readSeatModelRecord(dir), undefined)

  writeFileSync(
    recordPath,
    JSON.stringify({ atMs: 'bad', model: 'opus' }),
    'utf8',
  )
  assert.deepEqual(await mod.readSeatModelRecord(dir), {
    atMs: 0,
    model: 'opus',
  })

  await mod.writeSeatModelRecord({ atMs: 100, cacheDir: dir, model: 'opus' })
  assert.deepEqual(await mod.readSeatModelRecord(dir), {
    atMs: 0,
    model: 'opus',
  })

  await mod.writeSeatModelRecord({ atMs: 200, cacheDir: dir, model: 'sonnet' })
  assert.deepEqual(await mod.readSeatModelRecord(dir), {
    atMs: 200,
    model: 'sonnet',
  })

  const nestedDir = path.join(dir, 'nested')
  await mod.writeSeatModelRecord({
    atMs: 300,
    cacheDir: nestedDir,
    model: 'haiku',
  })
  assert.deepEqual(await mod.readSeatModelRecord(nestedDir), {
    atMs: 300,
    model: 'haiku',
  })
})

test('measureSpendSnapshot aggregates Anthropic-billed usage and offload spends', async t => {
  resetMainState(t)
  const scan = emptyScan()
  scan.byModel.set('claude-sonnet-4-6', {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 1_000_000,
    output: 0,
    requests: 2,
  })
  scan.byModel.set('openai/gpt-5', {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 1_000_000,
    output: 0,
    requests: 5,
  })
  scan.byModelSpeed.set('claude-sonnet-4-6|standard', {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 1_000_000,
    model: 'claude-sonnet-4-6',
    output: 0,
    requests: 2,
    speed: 'standard',
  })
  scan.byModelSpeed.set('openai/gpt-5|standard', {
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    input: 1_000_000,
    model: 'openai/gpt-5',
    output: 0,
    requests: 5,
    speed: 'standard',
  })
  state.scanUsage = async () => scan
  state.readOffloadSpend = async () => [
    {
      authoritativeRemaining: 0.75,
      authoritativeUsd: 12.5,
      messages: 3,
      model: 'gpt-5',
      provider: 'openai',
      quotaSource: 'cached-rollout',
      rateWindowMinutes: 300,
      usd: 1.5,
      windowRequests: 3,
    },
    {
      messages: 1,
      model: 'glm',
      provider: 'synthetic',
      usd: 0,
      windowRequests: 1,
    },
  ]

  const snapshot = await mod.measureSpendSnapshot({
    nowMs: 5000,
    window: { fromMs: 1000, toMs: 5000 },
  })
  assert.equal(snapshot.measuredAtMs, 5000)
  assert.equal(snapshot.windowFromMs, 1000)
  assert.equal(snapshot.requests, 2)
  assert.deepEqual(snapshot.offload?.openai, {
    authoritativeRemaining: 0.75,
    authoritativeUsd: 12.5,
    messages: 3,
    quotaSource: 'cached-rollout',
    rateWindowMinutes: 300,
    usd: 1.5,
    windowRequests: 3,
  })
  assert.deepEqual(snapshot.offload?.synthetic, {
    messages: 1,
    quotaSource: undefined,
    usd: 0,
    windowRequests: 1,
  })
})

test('snapshotIsFresh, writeSpendSnapshot, readFreshestSnapshot, and resolveSpendSnapshot handle cache hits, misses, staleness, and write/measure errors', async t => {
  const dir = makeTempDir(t)
  const baseSnapshot: SpendSnapshot = {
    measuredAtMs: 1000,
    requests: 1,
    unpricedModelCount: 0,
    usd: 2.5,
    windowFromMs: 500,
  }

  assert.equal(
    mod.snapshotIsFresh(baseSnapshot, {
      nowMs: 1100,
      ttlMs: 200,
      windowFromMs: 500,
    }),
    true,
  )
  assert.equal(
    mod.snapshotIsFresh(baseSnapshot, {
      nowMs: 1200,
      ttlMs: 200,
      windowFromMs: 500,
    }),
    false,
  )
  assert.equal(
    mod.snapshotIsFresh(baseSnapshot, {
      nowMs: 900,
      ttlMs: 200,
      windowFromMs: 500,
    }),
    false,
  )
  assert.equal(
    mod.snapshotIsFresh(baseSnapshot, {
      nowMs: 1100,
      ttlMs: 200,
      windowFromMs: 600,
    }),
    false,
  )

  assert.equal(
    await mod.readFreshestSnapshot({
      cacheDir: path.join(dir, 'missing'),
      nowMs: 1100,
      ttlMs: 500,
      windowFromMs: 500,
    }),
    undefined,
  )

  writeFileSync(path.join(dir, 'notes.txt'), 'ignored', 'utf8')
  mkdirSync(path.join(dir, 'subdir.json'))
  writeFileSync(path.join(dir, 'corrupt.json'), '{bad', 'utf8')
  writeFileSync(
    path.join(dir, 'wrong-window.json'),
    JSON.stringify({ ...baseSnapshot, windowFromMs: 1 }),
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'future.json'),
    JSON.stringify({ ...baseSnapshot, measuredAtMs: 9999 }),
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'older.json'),
    JSON.stringify({ ...baseSnapshot, measuredAtMs: 800, usd: 1 }),
    'utf8',
  )
  await mod.writeSpendSnapshot({ cacheDir: dir, snapshot: baseSnapshot })

  const writtenMode =
    statSync(path.join(dir, mod.STATUSLINE_SNAPSHOT_NAME)).mode & 0o777
  assert.equal(writtenMode, 0o600)

  const fresh = await mod.readFreshestSnapshot({
    cacheDir: dir,
    nowMs: 1100,
    ttlMs: 200,
    windowFromMs: 500,
  })
  assert.deepEqual(fresh, baseSnapshot)

  assert.equal(
    await mod.readFreshestSnapshot({
      cacheDir: dir,
      nowMs: 1500,
      ttlMs: 200,
      windowFromMs: 500,
    }),
    undefined,
  )
  assert.deepEqual(
    await mod.readFreshestSnapshot({
      allowStale: true,
      cacheDir: dir,
      nowMs: 1500,
      ttlMs: 200,
      windowFromMs: 500,
    }),
    baseSnapshot,
  )

  let measureCount = 0
  const hit = await mod.resolveSpendSnapshot({
    cacheDir: dir,
    measure: async () => {
      measureCount += 1
      return baseSnapshot
    },
    nowMs: 1100,
    ttlMs: 200,
    windowFromMs: 500,
  })
  assert.deepEqual(hit, baseSnapshot)
  assert.equal(measureCount, 0)

  const staleFallback = await mod.resolveSpendSnapshot({
    cacheDir: dir,
    measure: async () => {
      throw new Error('measure failed')
    },
    nowMs: 1500,
    ttlMs: 200,
    windowFromMs: 500,
  })
  assert.deepEqual(staleFallback, baseSnapshot)

  const emptyDir = makeTempDir(t)
  await assert.rejects(
    () =>
      mod.resolveSpendSnapshot({
        cacheDir: emptyDir,
        measure: async () => {
          throw new Error('boom')
        },
        nowMs: 1500,
        ttlMs: 200,
        windowFromMs: 500,
      }),
    /boom/u,
  )

  const freshDir = makeTempDir(t)
  const freshMeasured: SpendSnapshot = { ...baseSnapshot, measuredAtMs: 1500 }
  const resolved = await mod.resolveSpendSnapshot({
    cacheDir: freshDir,
    measure: async () => freshMeasured,
    nowMs: 1500,
    ttlMs: 200,
    windowFromMs: 500,
  })
  assert.deepEqual(resolved, freshMeasured)
  assert.equal(
    JSON.parse(
      readFileSync(path.join(freshDir, mod.STATUSLINE_SNAPSHOT_NAME), 'utf8'),
    ).measuredAtMs,
    1500,
  )

  const fileAsDir = path.join(dir, 'not-a-dir')
  writeFileSync(fileAsDir, 'x', 'utf8')
  const writeFailResolved = await mod.resolveSpendSnapshot({
    cacheDir: fileAsDir,
    measure: async () => freshMeasured,
    nowMs: 1500,
    ttlMs: 200,
    windowFromMs: 500,
  })
  assert.deepEqual(writeFailResolved, freshMeasured)
})

test('statuslineModelLabel extracts display_name, id, or undefined', () => {
  assert.equal(mod.statuslineModelLabel(undefined), undefined)
  assert.equal(mod.statuslineModelLabel({ model: null }), undefined)
  assert.equal(mod.statuslineModelLabel({ model: 'opus' }), undefined)
  assert.equal(
    mod.statuslineModelLabel({
      model: { display_name: 'Opus 4.5', id: 'claude-opus-4-5' },
    }),
    'Opus 4.5',
  )
  assert.equal(
    mod.statuslineModelLabel({
      model: { display_name: '', id: 'claude-sonnet-4-6' },
    }),
    'claude-sonnet-4-6',
  )
  assert.equal(mod.statuslineModelLabel({ model: { id: '' } }), undefined)
})

test('readClaudeModelFromSettings and existingReportPath read configured files fail-soft', async t => {
  const dir = makeTempDir(t)
  const settingsPath = path.join(dir, 'settings.json')
  const reportPath = path.join(dir, 'report.html')

  state.claudeSettingsPath = settingsPath
  assert.equal(mod.readClaudeModelFromSettings(), undefined)

  writeFileSync(settingsPath, '{bad json', 'utf8')
  assert.equal(mod.readClaudeModelFromSettings(), undefined)

  writeFileSync(settingsPath, JSON.stringify({ model: '' }), 'utf8')
  assert.equal(mod.readClaudeModelFromSettings(), undefined)

  writeFileSync(
    settingsPath,
    JSON.stringify({ model: 'claude-sonnet-4-6' }),
    'utf8',
  )
  assert.equal(mod.readClaudeModelFromSettings(), 'claude-sonnet-4-6')

  state.spendReportPath = reportPath
  assert.equal(await mod.existingReportPath(), undefined)

  writeFileSync(reportPath, '<html></html>', 'utf8')
  assert.equal(await mod.existingReportPath(), reportPath)
})

test('main --measure writes snapshot and only emits empty json line when --json is set', async t => {
  resetMainState(t, ['--measure'])
  assert.equal(await mod.main(), 0)
  assert.equal(state.writtenLines.length, 0)
  const written = JSON.parse(
    readFileSync(
      path.join(mod.SPEND_CACHE_DIR, mod.STATUSLINE_SNAPSHOT_NAME),
      'utf8',
    ),
  ) as SpendSnapshot
  assert.equal(written.requests, 0)

  resetMainState(t, ['--measure', '--json'])
  assert.equal(await mod.main(), 0)
  assert.deepEqual(state.writtenLines, [''])
})

test('main renders statusline with budget, active seat record, and offload snapshot', async t => {
  resetMainState(t)
  state.readBudgetConfig = async () => makeBudget()
  state.readStatuslinePayload = async () => ({
    context_window: { used_percentage: 25 },
    model: { display_name: 'Sonnet 4.6' },
  })
  state.readOffloadSpend = async () => [
    {
      authoritativeRemaining: 0.5,
      messages: 2,
      model: 'gpt-5',
      provider: 'openai',
      quotaSource: 'cached-rollout',
      rateWindowMinutes: 300,
      usd: 1,
      windowRequests: 2,
    },
  ]

  assert.equal(await mod.main(), 0)
  assert.equal(state.writtenLines.length, 1)
  assert.match(state.writtenLines[0]!, /Sonnet 4\.6/u)
  assert.match(state.writtenLines[0]!, /OAI 50% rem/u)
  assert.deepEqual(
    (await mod.readSeatModelRecord(mod.SPEND_CACHE_DIR))?.model,
    'Sonnet 4.6',
  )
})

test('main skips seat record when parked, reads fallback settings model without budget, and handles inner/outer errors', async t => {
  resetMainState(t)
  const dir = makeTempDir(t)
  const settingsPath = path.join(dir, 'settings.json')
  writeFileSync(
    settingsPath,
    JSON.stringify({ model: 'claude-opus-4-6' }),
    'utf8',
  )
  state.claudeSettingsPath = settingsPath
  process.env['AI_BALANCER_PRIMARY_PROVIDER'] = 'openai'
  assert.equal(await mod.main(), 0)
  assert.equal(await mod.readSeatModelRecord(mod.SPEND_CACHE_DIR), undefined)
  assert.match(state.writtenLines[0]!, /claude-opus-4-6/u)

  resetMainState(t)
  mkdirSync(path.join(mod.SPEND_CACHE_DIR, mod.SEAT_MODEL_RECORD_NAME), {
    recursive: true,
  })
  state.readBudgetConfig = async () => makeBudget()
  state.readStatuslinePayload = async () => ({
    model: { display_name: 'Haiku' },
  })
  state.scanUsage = async () => {
    throw new Error('scan failure')
  }
  assert.equal(await mod.main(), 0)
  assert.equal(state.writtenLines.length, 1)
  assert.match(state.writtenLines[0]!, /est unknown\/mo/u)

  resetMainState(t)
  state.readStatuslinePayload = async () => {
    throw new Error('stdin failure')
  }
  assert.equal(await mod.main(), 0)
  assert.deepEqual(state.writtenLines, [])

  resetMainState(t, ['--json'])
  state.readStatuslinePayload = async () => {
    throw new Error('stdin failure')
  }
  assert.equal(await mod.main(), 0)
  assert.deepEqual(state.writtenLines, [''])
})
