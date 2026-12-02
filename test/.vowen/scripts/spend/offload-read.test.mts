import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SyntheticQuota } from '../../../../.vowen/scripts/ai/synthetic-quota.mts'
import type { CodexAccountUsage } from '../../../../.vowen/scripts/spend/codex-account.mts'
import type { CodexRateLimit } from '../../../../.vowen/scripts/spend/codex-usage.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'offload-read-test-'))
const MOCK_KEY = Symbol.for('vowen.test.offloadReadMocks')

interface OffloadReadMockState {
  codexAccountUsage: CodexAccountUsage
  codexModel: string | undefined
  codexRateLimit: CodexRateLimit | undefined
  defaultDbPath: string
  fireworksUsd: number | undefined
  syntheticQuota: SyntheticQuota | undefined
}

const mockState: OffloadReadMockState = {
  codexAccountUsage: {
    buckets: [],
    checkedAt: '2026-11-29T00:00:00.000Z',
    source: 'codex-api',
  },
  codexModel: undefined,
  codexRateLimit: undefined,
  defaultDbPath: path.join(tempRoot, 'missing-default.db'),
  fireworksUsd: undefined,
  syntheticQuota: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SPEND_DIR = path.resolve(process.cwd(), '.vowen/scripts/spend')
const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')

function fileHref(dir: string, rel: string): string {
  return pathToFileURL(path.join(dir, rel)).href
}

const MOCK_URLS = new Map<string, string>([
  [
    'mock:offload-read-offload',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export * from '${fileHref(SPEND_DIR, 'offload.mts')}'
export function opencodeDbPath() {
  return state.defaultDbPath
}
`,
  ],
  [
    'mock:offload-read-codex-model',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export function readCodexModel() {
  return state.codexModel
}
`,
  ],
  [
    'mock:offload-read-codex-usage',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export { remainingFromRateLimit } from '${fileHref(SPEND_DIR, 'codex-usage.mts')}'
export function readCodexRateLimit() {
  return state.codexRateLimit
}
`,
  ],
  [
    'mock:offload-read-fireworks-usage',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export async function readFireworksSpend() {
  return state.fireworksUsd
}
`,
  ],
  [
    'mock:offload-read-synthetic-quota',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export { remainingFromQuota } from '${fileHref(AI_DIR, 'synthetic-quota.mts')}'
export async function readSyntheticQuota() {
  return state.syntheticQuota
}
`,
  ],
  [
    'mock:offload-read-codex-account',
    `
const state = globalThis[Symbol.for('vowen.test.offloadReadMocks')]
export async function readCodexAccountUsage() {
  return state.codexAccountUsage
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_URLS.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/spend/offload-read.mts')) {
      if (specifier === './offload.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-offload' }
      }
      if (specifier === '../ai/codex-model.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-codex-model' }
      }
      if (specifier === './codex-usage.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-codex-usage' }
      }
      if (specifier === './fireworks-usage.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-fireworks-usage' }
      }
      if (specifier === '../ai/synthetic-quota.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-synthetic-quota' }
      }
      if (specifier === './codex-account.mts') {
        return { shortCircuit: true, url: 'mock:offload-read-codex-account' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { readAuthoritativeRemaining, readOffloadSpend } =
  await import('../../../../.vowen/scripts/spend/offload-read.mts')
const { PROVIDER_FIREWORKS, PROVIDER_OPENAI, PROVIDER_SYNTHETIC } =
  await import('../../../../.vowen/scripts/spend/offload.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.codexAccountUsage = {
    buckets: [],
    checkedAt: '2026-11-29T00:00:00.000Z',
    source: 'codex-api',
  }
  mockState.codexModel = undefined
  mockState.codexRateLimit = undefined
  mockState.defaultDbPath = path.join(tempRoot, 'missing-default.db')
  mockState.fireworksUsd = undefined
  mockState.syntheticQuota = undefined
}

function createTempMessageDb(
  filePath: string,
  rows: ReadonlyArray<{ data: string; time_created: number }>,
): void {
  const sqlite = process.getBuiltinModule('node:sqlite')
  assert.ok(sqlite, 'node:sqlite builtin should be available')
  const db = new sqlite.DatabaseSync(filePath)
  try {
    db.exec('create table message (time_created integer, data text)')
    const insert = db.prepare(
      'insert into message (time_created, data) values (?, ?)',
    )
    for (const row of rows) {
      insert.run(row.time_created, row.data)
    }
  } finally {
    db.close()
  }
}

test('readAuthoritativeRemaining returns empty object when quota is undefined', async () => {
  resetMocks()
  assert.deepEqual(await readAuthoritativeRemaining(), {})
})

test('readAuthoritativeRemaining computes remaining synthetic fraction', async () => {
  resetMocks()
  mockState.syntheticQuota = {
    limit: 500,
    renewsAt: '2026-11-29T05:00:00.000Z',
    requests: 125,
  }
  assert.deepEqual(await readAuthoritativeRemaining(), { synthetic: 0.75 })
})

test('readOffloadSpend reads sqlite rows and cached rollout codex limits', async t => {
  resetMocks()
  const dbPath = path.join(tempRoot, 'opencode-cached.db')
  const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0)
  const monthFromMs = Date.UTC(2026, 10, 1)
  createTempMessageDb(dbPath, [
    {
      data: JSON.stringify({
        cost: 12.5,
        modelID: 'accounts/fireworks/models/kimi-k2p7-code',
        providerID: PROVIDER_FIREWORKS,
        role: 'assistant',
      }),
      time_created: nowMs - 60_000,
    },
    {
      data: JSON.stringify({
        cost: 0,
        modelID: 'hf:moonshotai/Kimi-K2.7-Code',
        providerID: PROVIDER_SYNTHETIC,
        role: 'assistant',
      }),
      time_created: nowMs - 30_000,
    },
  ])
  mockState.codexModel = 'gpt-5.4'
  mockState.codexRateLimit = {
    planType: 'pro',
    resetsAtMs: nowMs + 3_600_000,
    usedPercent: 40,
    windowMinutes: 300,
  }

  const spend = await readOffloadSpend({ monthFromMs, nowMs }, dbPath)
  assert.equal(spend.length, 3)

  const fw = spend.find(item => item.provider === PROVIDER_FIREWORKS)
  assert.deepEqual(fw, {
    messages: 1,
    model: 'kimi-k2.7-code',
    provider: PROVIDER_FIREWORKS,
    usd: 12.5,
    windowRequests: 1,
  })

  const openai = spend.find(item => item.provider === PROVIDER_OPENAI)
  assert.deepEqual(openai, {
    authoritativeRemaining: 0.6,
    messages: 0,
    model: 'gpt-5.4',
    provider: PROVIDER_OPENAI,
    quotaSource: 'cached-rollout',
    rateWindowMinutes: 300,
    usd: 0,
    windowRequests: 0,
  })

  const syn = spend.find(item => item.provider === PROVIDER_SYNTHETIC)
  assert.deepEqual(syn, {
    messages: 1,
    model: 'kimi-k2.7-code',
    provider: PROVIDER_SYNTHETIC,
    usd: 0,
    windowRequests: 1,
  })
  t.diagnostic('verified sqlite read + cached rollout')
})

test('readOffloadSpend uses authoritative provider surfaces when requested', async () => {
  resetMocks()
  const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0)
  const monthFromMs = Date.UTC(2026, 10, 1)
  mockState.fireworksUsd = 42.25
  mockState.syntheticQuota = {
    limit: 500,
    renewsAt: '2026-11-29T05:00:00.000Z',
    requests: 200,
  }
  mockState.codexAccountUsage = {
    buckets: [
      {
        limitId: 'other',
        primary: { resetsAt: 1000, usedPercent: 99, windowDurationMins: 60 },
      },
      {
        limitId: 'codex',
        primary: { resetsAt: 1000, usedPercent: 20, windowDurationMins: 300 },
        secondary: {
          resetsAt: 2000,
          usedPercent: 75,
          windowDurationMins: 10_080,
        },
        spendControlReached: false,
      },
    ],
    checkedAt: '2026-11-29T12:00:00.000Z',
    source: 'codex-api',
  }

  const spend = await readOffloadSpend({
    authoritative: true,
    monthFromMs,
    nowMs,
  })

  const fw = spend.find(item => item.provider === PROVIDER_FIREWORKS)
  assert.equal(fw?.authoritativeUsd, 42.25)

  const openai = spend.find(item => item.provider === PROVIDER_OPENAI)
  assert.deepEqual(openai, {
    authoritativeRemaining: 0.25,
    messages: 0,
    model: '',
    provider: PROVIDER_OPENAI,
    quotaSource: 'codex-api',
    rateWindowMinutes: 10_080,
    usd: 0,
    windowRequests: 0,
  })

  const syn = spend.find(item => item.provider === PROVIDER_SYNTHETIC)
  assert.equal(syn?.authoritativeRemaining, 0.6)
})

test('readOffloadSpend zeroes codex remaining when spend control is reached', async () => {
  resetMocks()
  const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0)
  mockState.codexAccountUsage = {
    buckets: [
      {
        limitId: 'codex',
        primary: { resetsAt: 1000, usedPercent: 10, windowDurationMins: 300 },
        secondary: null,
        spendControlReached: true,
      },
    ],
    checkedAt: '2026-11-29T12:00:00.000Z',
    source: 'codex-api',
  }

  const spend = await readOffloadSpend({
    authoritative: true,
    monthFromMs: nowMs - 86_400_000,
    nowMs,
  })
  const openai = spend.find(item => item.provider === PROVIDER_OPENAI)
  assert.equal(openai?.authoritativeRemaining, 0)
  assert.equal(openai?.rateWindowMinutes, 300)
})

test('readOffloadSpend degrades cleanly when codex live bucket has no windows or sqlite is missing', async t => {
  resetMocks()
  const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0)
  mockState.codexAccountUsage = {
    buckets: [{ limitId: 'codex', primary: null, secondary: null }],
    checkedAt: '2026-11-29T12:00:00.000Z',
    source: 'codex-api',
  }
  t.mock.method(process, 'getBuiltinModule', () => undefined)

  const spend = await readOffloadSpend(
    { authoritative: true, monthFromMs: nowMs - 86_400_000, nowMs },
    path.join(tempRoot, 'nonexistent.db'),
  )
  const openai = spend.find(item => item.provider === PROVIDER_OPENAI)
  assert.deepEqual(openai, {
    messages: 0,
    model: '',
    provider: PROVIDER_OPENAI,
    quotaSource: 'codex-api',
    usd: 0,
    windowRequests: 0,
  })
})
