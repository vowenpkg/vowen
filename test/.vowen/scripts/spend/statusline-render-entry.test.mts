import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { AvailabilityTable } from '../../../../.vowen/scripts/ai/provider/availability.mts'
import type { BudgetConfig } from '../../../../.vowen/scripts/spend/claude-usage.mts'

interface SpawnSyncCall {
  args: string[]
  cmd: string
  options: Record<string, unknown>
}

interface EntryMockState {
  availabilityTable: AvailabilityTable | undefined
  budget: BudgetConfig | undefined
  claudeSettingsFile: string
  payloadImpl: () => Promise<Record<string, unknown> | undefined>
  reportFile: string
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncImpl?: (() => { status: number | null }) | undefined
  vowenCacheDir: string
  writtenLines: string[]
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-statusline-render-entry-'),
)
const MOCK_KEY = Symbol.for('vowen.test.statuslineRenderEntryMocks')

const mockState: EntryMockState = {
  availabilityTable: undefined,
  budget: undefined,
  claudeSettingsFile: path.join(tempRoot, 'claude', 'settings.json'),
  payloadImpl: async () => undefined,
  reportFile: path.join(tempRoot, 'reports', 'spend-report', 'index.html'),
  spawnSyncCalls: [],
  vowenCacheDir: path.join(tempRoot, 'cache'),
  writtenLines: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ENTRY_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/spend/statusline-render-entry.mts',
    import.meta.url,
  ),
)
const ENTRY_URL = pathToFileURL(ENTRY_PATH).href

const MOCK_URLS: Readonly<Record<string, string>> = {
  '../ai/claude-model.mts': 'mock:sre-claude-model',
  '../ai/provider-availability.mts': 'mock:sre-availability',
  '../paths/runtime.mts': 'mock:sre-runtime',
  '../statusline/budget.mts': 'mock:sre-budget',
  '../statusline/output.mts': 'mock:sre-output',
  '../statusline/payload.mts': 'mock:sre-payload',
  './report/path.mts': 'mock:sre-report-path',
  'node:child_process': 'mock:sre-child-process',
}

const REAL_REPORT_PATH_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/spend/report/path.mts',
      import.meta.url,
    ),
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sre-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function spawnSync(cmd, args = [], options = {}) {
            state.spawnSyncCalls.push({ cmd, args: [...args], options })
            if (state.spawnSyncImpl) {
              return state.spawnSyncImpl()
            }
            return { status: 0 }
          }
        `,
      }
    }
    if (url === 'mock:sre-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export const VOWEN_CACHE_DIR = state.vowenCacheDir
        `,
      }
    }
    if (url === 'mock:sre-availability') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function readAvailabilityTable() {
            return state.availabilityTable
          }
        `,
      }
    }
    if (url === 'mock:sre-claude-model') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function claudeSettingsPath() {
            return state.claudeSettingsFile
          }
        `,
      }
    }
    if (url === 'mock:sre-report-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { osc8Href, osc8Link } from ${JSON.stringify(REAL_REPORT_PATH_URL)}
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function spendReportPath() {
            return state.reportFile
          }
        `,
      }
    }
    if (url === 'mock:sre-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function writeStatusline(line) {
            state.writtenLines.push(line)
          }
        `,
      }
    }
    if (url === 'mock:sre-budget') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function readNativeStatuslineBudget() {
            return state.budget
          }
        `,
      }
    }
    if (url === 'mock:sre-payload') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.statuslineRenderEntryMocks')]
          export function readStatuslinePayload() {
            return state.payloadImpl()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ENTRY_URL) {
      const mocked = MOCK_URLS[specifier]
      if (mocked) {
        return { shortCircuit: true, url: mocked }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, statuslineNodeExecutable } = await import(ENTRY_URL)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetCase(): void {
  const spendCacheDir = path.join(mockState.vowenCacheDir, 'socket-model-cost')
  rmSync(mockState.vowenCacheDir, { force: true, recursive: true })
  rmSync(path.dirname(mockState.claudeSettingsFile), {
    force: true,
    recursive: true,
  })
  rmSync(path.dirname(mockState.reportFile), { force: true, recursive: true })
  mockState.availabilityTable = undefined
  mockState.budget = undefined
  mockState.payloadImpl = async () => undefined
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncImpl = undefined
  mockState.writtenLines.length = 0
  void spendCacheDir
}

function makeBudget(): BudgetConfig {
  return {
    ceiling: { daily: 20, monthly: 400 },
    emergencyPerGrant: 10,
    emergencyReserve: 50,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: 10, monthly: 200 },
    target: { daily: 5, monthly: 100 },
    warnEveryPct: 10,
  }
}

function currentMonthStartMs(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}

test('statuslineNodeExecutable preserves node executables and falls back to node', () => {
  assert.equal(statuslineNodeExecutable('node'), 'node')
  assert.equal(
    statuslineNodeExecutable('/usr/local/bin/node'),
    '/usr/local/bin/node',
  )
  assert.equal(statuslineNodeExecutable('/tools/NODE.EXE'), '/tools/NODE.EXE')
  assert.equal(statuslineNodeExecutable('/usr/local/bin/vowen'), 'node')
})

test('main handles missing cache, empty cache, missing settings, and missing report path', async () => {
  resetCase()
  const code = await main()
  assert.equal(code, 0)
  assert.equal(mockState.writtenLines.length, 1)
  assert.equal(
    mockState.writtenLines[0],
    'Claude | ctx unknown used | no budget configured',
  )
  assert.equal(mockState.spawnSyncCalls.length, 0)

  resetCase()
  mkdirSync(path.join(mockState.vowenCacheDir, 'socket-model-cost'), {
    recursive: true,
  })
  await main()
  assert.equal(
    mockState.writtenLines[0],
    'Claude | ctx unknown used | no budget configured',
  )
})

test('main reads claude settings fallback model and handles non-string model key', async () => {
  resetCase()
  mkdirSync(path.dirname(mockState.claudeSettingsFile), { recursive: true })
  writeFileSync(
    mockState.claudeSettingsFile,
    JSON.stringify({ model: '' }),
    'utf8',
  )
  await main()
  assert.equal(
    mockState.writtenLines[0],
    'Claude | ctx unknown used | no budget configured',
  )

  resetCase()
  mkdirSync(path.dirname(mockState.claudeSettingsFile), { recursive: true })
  writeFileSync(
    mockState.claudeSettingsFile,
    JSON.stringify({ model: 'anthropic/claude-opus-4-6' }),
    'utf8',
  )
  await main()
  assert.equal(
    mockState.writtenLines[0],
    'claude-opus-4-6 | ctx unknown used | no budget configured',
  )
})

test('main selects freshest matching snapshot, skips non-json and unreadable entries, and resolves report path', async () => {
  resetCase()
  const spendCacheDir = path.join(mockState.vowenCacheDir, 'socket-model-cost')
  mkdirSync(spendCacheDir, { recursive: true })
  mkdirSync(path.dirname(mockState.reportFile), { recursive: true })
  writeFileSync(mockState.reportFile, '<html></html>', 'utf8')

  const nowMs = Date.now()
  const windowFromMs = currentMonthStartMs(new Date(nowMs))

  // Non-json file
  writeFileSync(path.join(spendCacheDir, 'README.txt'), 'ignored', 'utf8')
  // Directory ending in .json triggers readFileSync error inside catch block
  mkdirSync(path.join(spendCacheDir, 'unreadable.json'))
  // Wrong window snapshot
  writeFileSync(
    path.join(spendCacheDir, 'other-window.json'),
    JSON.stringify({
      measuredAtMs: nowMs - 1000,
      requests: 1,
      unpricedModelCount: 0,
      usd: 99,
      windowFromMs: windowFromMs - 10_000,
    }),
    'utf8',
  )
  // Older matching snapshot
  writeFileSync(
    path.join(spendCacheDir, 'older.json'),
    JSON.stringify({
      measuredAtMs: nowMs - 20_000,
      requests: 2,
      unpricedModelCount: 0,
      usd: 80,
      windowFromMs,
    }),
    'utf8',
  )
  // Fresher matching snapshot
  writeFileSync(
    path.join(spendCacheDir, 'fresher.json'),
    JSON.stringify({
      measuredAtMs: nowMs - 5000,
      offload: {
        'fireworks-ai': { messages: 2, usd: 10, windowRequests: 2 },
      },
      requests: 5,
      unpricedModelCount: 0,
      usd: 25,
      windowFromMs,
    }),
    'utf8',
  )

  mockState.budget = makeBudget()
  mockState.payloadImpl = async () => ({
    context_window: { used_percentage: 12 },
    model: { display_name: 'Sonnet 4' },
  })
  const code = await main()
  assert.equal(code, 0)
  assert.equal(mockState.spawnSyncCalls.length, 0)
  assert.match(mockState.writtenLines[0] ?? '', /Sonnet 4/)
  assert.match(mockState.writtenLines[0] ?? '', /est 75% rem\/mo/)
  assert.match(mockState.writtenLines[0] ?? '', /FW 90% rem\/mo/)
})

test('main refreshes snapshot when budget exists and fresh cache is missing, and falls back to stale cache if refresh fails', async () => {
  resetCase()
  const spendCacheDir = path.join(mockState.vowenCacheDir, 'socket-model-cost')
  mkdirSync(spendCacheDir, { recursive: true })
  const nowMs = Date.now()
  const windowFromMs = currentMonthStartMs(new Date(nowMs))

  // Stale snapshot (older than 300_000ms)
  writeFileSync(
    path.join(spendCacheDir, 'stale.json'),
    JSON.stringify({
      measuredAtMs: nowMs - 600_000,
      requests: 3,
      unpricedModelCount: 0,
      usd: 30,
      windowFromMs,
    }),
    'utf8',
  )

  // Case 1: budget set, spawnSync throws -> falls back to stale snapshot
  mockState.budget = makeBudget()
  mockState.spawnSyncImpl = () => {
    throw new Error('spawn failed')
  }
  await main()
  assert.equal(mockState.spawnSyncCalls.length, 1)
  assert.match(mockState.writtenLines[0] ?? '', /est 70% rem\/mo/)
  assert.match(mockState.writtenLines[0] ?? '', /stale/)

  // Case 2: budget set, spawnSync writes a fresh snapshot
  mockState.writtenLines.length = 0
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncImpl = () => {
    writeFileSync(
      path.join(spendCacheDir, 'fresh.json'),
      JSON.stringify({
        measuredAtMs: Date.now(),
        requests: 4,
        unpricedModelCount: 0,
        usd: 10,
        windowFromMs,
      }),
      'utf8',
    )
    return { status: 0 }
  }
  await main()
  assert.equal(mockState.spawnSyncCalls.length, 1)
  assert.match(mockState.writtenLines[0] ?? '', /est 90% rem\/mo/)
  assert.doesNotMatch(mockState.writtenLines[0] ?? '', /stale/)
})

test('main stays fail-soft on error and emits empty json line only with --json', async t => {
  resetCase()
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  mockState.payloadImpl = async () => {
    throw new Error('boom')
  }

  process.argv = [process.execPath, ENTRY_PATH]
  assert.equal(await main(), 0)
  assert.deepEqual(mockState.writtenLines, [])

  process.argv = [process.execPath, ENTRY_PATH, '--json']
  assert.equal(await main(), 0)
  assert.deepEqual(mockState.writtenLines, [''])
})

test('CLI subprocess handles --help and executes main with --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sre-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const help = spawnSync(process.execPath, [ENTRY_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(
    help.stdout,
    /Usage: node \.vowen\/scripts\/spend\/statusline-render-entry\.mts/,
  )

  const hookPath = path.join(dir, 'entry-hook.mjs')
  const cacheDir = path.join(dir, 'cache')
  const settingsFile = path.join(dir, 'settings.json')
  const reportFile = path.join(dir, 'report', 'index.html')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
const ENTRY_URL = ${JSON.stringify(ENTRY_URL)}
const REAL_REPORT_PATH_URL = ${JSON.stringify(REAL_REPORT_PATH_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ENTRY_URL) {
      if (specifier === '../paths/runtime.mts') return { shortCircuit: true, url: 'mock:cli-runtime' }
      if (specifier === '../ai/provider-availability.mts') return { shortCircuit: true, url: 'mock:cli-avail' }
      if (specifier === '../ai/claude-model.mts') return { shortCircuit: true, url: 'mock:cli-model' }
      if (specifier === './report/path.mts') return { shortCircuit: true, url: 'mock:cli-report' }
      if (specifier === '../statusline/budget.mts') return { shortCircuit: true, url: 'mock:cli-budget' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-runtime') {
      return { format: 'module', shortCircuit: true, source: 'export const VOWEN_CACHE_DIR = ${JSON.stringify(cacheDir)}' }
    }
    if (url === 'mock:cli-avail') {
      return { format: 'module', shortCircuit: true, source: 'export function readAvailabilityTable() { return undefined }' }
    }
    if (url === 'mock:cli-model') {
      return { format: 'module', shortCircuit: true, source: 'export function claudeSettingsPath() { return ${JSON.stringify(settingsFile)} }' }
    }
    if (url === 'mock:cli-report') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export { osc8Href, osc8Link } from ' + ${JSON.stringify(JSON.stringify(REAL_REPORT_PATH_URL))} + '; export function spendReportPath() { return ' + ${JSON.stringify(JSON.stringify(reportFile))} + ' }',
      }
    }
    if (url === 'mock:cli-budget') {
      return { format: 'module', shortCircuit: true, source: 'export function readNativeStatuslineBudget() { return undefined }' }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const run = spawnSync(
    process.execPath,
    ['--import', hookPath, ENTRY_PATH, '--json'],
    {
      encoding: 'utf8',
      input: JSON.stringify({ model: { display_name: 'Haiku' } }),
    },
  )
  assert.equal(run.status, 0, run.stderr)
  const parsed = JSON.parse(run.stdout.trim()) as { line: string }
  assert.equal(parsed.line, 'Haiku | ctx unknown used | no budget configured')
})
