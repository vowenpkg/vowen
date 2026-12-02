import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import type { AccountIdentity } from '../../../../.vowen/scripts/spend/claude-usage.mts'
import type { CodexAccountUsage } from '../../../../.vowen/scripts/spend/codex-account.mts'
import type { LedgerReport } from '../../../../.vowen/scripts/spend/ledger-report.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ledger-report-test-'))
const MOCK_KEY = Symbol.for('vowen.test.ledgerReportMocks')

interface LedgerReportMockState {
  codexUsage: CodexAccountUsage
  defaultIdentity: AccountIdentity | undefined
}

const mockState: LedgerReportMockState = {
  codexUsage: {
    buckets: [],
    checkedAt: '2026-11-29T00:00:00.000Z',
    source: 'codex-api',
  },
  defaultIdentity: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')

function scriptHref(rel: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, rel)).href
}

const MOCK_URLS = new Map<string, string>([
  [
    'mock:ledger-report-codex-account',
    `
const state = globalThis[Symbol.for('vowen.test.ledgerReportMocks')]
export { formatCodexAccountUsage } from '${scriptHref('spend/codex-account.mts')}'
export async function readCodexAccountUsage() {
  return state.codexUsage
}
`,
  ],
  [
    'mock:ledger-report-claude-usage',
    `
import {
  billsMarginalMoney,
  readAccountIdentity as realReadAccountIdentity,
} from '${scriptHref('spend/claude-usage.mts')}'
const state = globalThis[Symbol.for('vowen.test.ledgerReportMocks')]
export { billsMarginalMoney }
export async function readAccountIdentity(profilePath) {
  if (profilePath === undefined) {
    return state.defaultIdentity
  }
  return realReadAccountIdentity(profilePath)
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
    if (
      context.parentURL?.endsWith('/.vowen/scripts/spend/ledger-report.mts')
    ) {
      if (specifier === '../ai-balancer-savings.mts') {
        return {
          shortCircuit: true,
          url: scriptHref('ai/balancer-savings.mts'),
        }
      }
      if (specifier === './codex-account.mts') {
        return { shortCircuit: true, url: 'mock:ledger-report-codex-account' }
      }
      if (specifier === './claude-usage.mts') {
        return { shortCircuit: true, url: 'mock:ledger-report-claude-usage' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildLedgerReport, formatLedgerReport } =
  await import('../../../../.vowen/scripts/spend/ledger-report.mts')
const { LEDGER_DIR_ENV, recordUsage } =
  await import('../../../../.vowen/scripts/ai/balancer/usage-ledger.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.codexUsage = {
    buckets: [],
    checkedAt: '2026-11-29T00:00:00.000Z',
    source: 'codex-api',
  }
  mockState.defaultIdentity = undefined
}

test('buildLedgerReport works with default options in an isolated env', async () => {
  resetMocks()
  const emptyLedger = path.join(tempRoot, 'empty-default-ledger')
  mkdirSync(emptyLedger, { recursive: true })
  await withEnv(
    {
      [LEDGER_DIR_ENV]: emptyLedger,
      CLAUDECODE: undefined,
      CLAUDE_CODE_ENTRYPOINT: undefined,
      CODEX_INTERNAL_ORIGINATOR: undefined,
      CODEX_THREAD_ID: undefined,
    },
    async () => {
      const report = await buildLedgerReport()
      assert.equal(report.harness, 'unknown')
      assert.equal(report.windowDays, 30)
      assert.equal(report.rows.length, 0)
      assert.equal(report.billsMarginalMoney, undefined)
      assert.equal(report.codex, undefined)
    },
  )
})

test('buildLedgerReport filters entries by window and aggregates sorted rungs for claude', async () => {
  resetMocks()
  const ledgerDir = path.join(tempRoot, 'claude-ledger')
  mkdirSync(ledgerDir, { recursive: true })
  const profilePath = path.join(tempRoot, 'claude-profile.json')
  writeFileSync(
    profilePath,
    JSON.stringify({
      oauthAccount: {
        billingType: 'subscription_quota',
        organizationUuid: 'org-123',
        seatTier: 'max_5x',
      },
    }),
    'utf8',
  )

  const now = Date.UTC(2026, 10, 29, 12, 0, 0)
  const dayMs = 86_400_000
  const env = { [LEDGER_DIR_ENV]: ledgerDir }

  recordUsage(
    {
      at: new Date(now - 2 * dayMs).toISOString(),
      attribution: 'dispatched-v1',
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
      credential: 'vowen',
      inputTokens: 200,
      outputTokens: 40,
      provider: 'fireworks-ai',
      wireModel: 'accounts/fireworks/models/kimi-k2p7-code',
    },
    { env },
  )
  recordUsage(
    {
      at: new Date(now - 1 * dayMs).toISOString(),
      attribution: 'dispatched-v1',
      cacheReadTokens: 500,
      cacheWriteTokens: 0,
      credential: 'client',
      inputTokens: 1000,
      outputTokens: 120,
      provider: 'anthropic',
      wireModel: 'claude-sonnet-4-5',
    },
    { env },
  )
  // Older than 7d windowDays, but inside 30d savings window
  recordUsage(
    {
      at: new Date(now - 15 * dayMs).toISOString(),
      attribution: 'dispatched-v1',
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      credential: 'vowen',
      inputTokens: 300,
      outputTokens: 30,
      provider: 'synthetic',
      wireModel: 'hf:zai-org/GLM-4.7',
    },
    { env },
  )
  // Future timestamp excluded from reportEntries
  recordUsage(
    {
      at: new Date(now + dayMs).toISOString(),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      credential: 'vowen',
      inputTokens: 9999,
      outputTokens: 10,
      provider: 'fireworks-ai',
      wireModel: 'future-model',
    },
    { env },
  )
  // Non-string timestamp written directly into ledger file
  const monthFile = path.join(ledgerDir, 'usage-2026-11.jsonl')
  writeFileSync(
    monthFile,
    `${JSON.stringify({
      at: 12_345,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      credential: 'vowen',
      inputTokens: 50,
      outputTokens: 5,
      provider: 'fireworks-ai',
      wireModel: 'bad-at',
    })}\n`,
    { flag: 'a' },
  )

  const report = await buildLedgerReport({
    env,
    harness: 'claude',
    now,
    profilePath,
    windowDays: 7,
  })

  assert.equal(report.harness, 'claude')
  assert.equal(report.seatTier, 'max_5x')
  assert.equal(report.billingType, 'subscription_quota')
  assert.equal(report.billsMarginalMoney, false)
  assert.equal(report.windowDays, 7)
  assert.equal(report.rows.length, 2)
  assert.equal(report.rows[0]?.provider, 'anthropic')
  assert.equal(report.rows[1]?.provider, 'fireworks-ai')

  const formatted = formatLedgerReport(report)
  assert.match(formatted, /Claude seat: max_5x \(subscription_quota\)/)
  assert.match(formatted, /bills marginal money: no/)
  assert.match(formatted, /Balancer usage, last 7 days:/)
  assert.match(formatted, /anthropic\/claude-sonnet-4-5 \[client\] 1 req/)
  assert.match(formatted, /1,500 prompt tok/)
})

test('buildLedgerReport reads codex usage via default and custom readers', async () => {
  resetMocks()
  const ledgerDir = path.join(tempRoot, 'codex-ledger')
  mkdirSync(ledgerDir, { recursive: true })
  const env = { [LEDGER_DIR_ENV]: ledgerDir }

  mockState.codexUsage = {
    buckets: [
      {
        limitId: 'codex',
        limitName: 'Codex',
        planType: 'pro',
        primary: {
          resetsAt: 1_700_000_000,
          usedPercent: 25,
          windowDurationMins: 300,
        },
      },
    ],
    checkedAt: '2026-11-29T10:00:00.000Z',
    source: 'codex-api',
  }

  const defaultReport = await buildLedgerReport({ env, harness: 'codex' })
  assert.equal(defaultReport.codex?.buckets.length, 1)
  const formattedDefault = formatLedgerReport(defaultReport)
  assert.match(formattedDefault, /Codex account: live signed-in API/)
  assert.match(
    formattedDefault,
    /No balancer usage recorded in the last 30 days/,
  )

  const customReport = await buildLedgerReport({
    env,
    harness: 'codex',
    readCodexUsage: async () => ({
      buckets: [],
      checkedAt: '2026-11-29T11:00:00.000Z',
      error: 'offline',
      source: 'codex-api',
    }),
  })
  assert.equal(customReport.codex?.error, 'offline')
  assert.match(formatLedgerReport(customReport), /unavailable \(offline\)/)
})

test('buildLedgerReport uses default profile reader for claude when profilePath is omitted', async () => {
  resetMocks()
  const ledgerDir = path.join(tempRoot, 'claude-default-profile')
  mkdirSync(ledgerDir, { recursive: true })
  mockState.defaultIdentity = {
    billingType: 'metered',
    id: 'abc123def456',
    seatTier: 'team',
  }

  const report = await buildLedgerReport({
    env: { [LEDGER_DIR_ENV]: ledgerDir },
    harness: 'claude',
  })
  assert.equal(report.seatTier, 'team')
  assert.equal(report.billingType, 'metered')
  assert.equal(report.billsMarginalMoney, true)
  assert.match(
    formatLedgerReport(report),
    /Claude seat: team \(metered\), bills marginal money: yes/,
  )
})

test('formatLedgerReport handles unknown harness and reports without savings', () => {
  const emptyUnknown: LedgerReport = {
    billingType: undefined,
    billsMarginalMoney: undefined,
    harness: 'unknown',
    rows: [],
    seatTier: undefined,
    windowDays: 14,
  }
  const formattedEmpty = formatLedgerReport(emptyUnknown)
  assert.match(formattedEmpty, /Active harness: unknown/)
  assert.match(formattedEmpty, /No balancer usage recorded in the last 14 days/)

  const nonEmptyClaudeFallback: LedgerReport = {
    billingType: undefined,
    billsMarginalMoney: true,
    harness: 'claude',
    rows: [
      {
        cacheReadTokens: 10,
        cacheWriteTokens: 20,
        credential: 'vowen',
        inputTokens: 70,
        outputTokens: 30,
        provider: 'fireworks-ai',
        requests: 2,
        wireModel: 'glm-5p2',
      },
    ],
    seatTier: undefined,
    windowDays: 7,
  }
  const formattedRows = formatLedgerReport(nonEmptyClaudeFallback)
  assert.match(
    formattedRows,
    /Claude seat: unknown \(unknown\), bills marginal money: yes/,
  )
  assert.match(
    formattedRows,
    /fireworks-ai\/glm-5p2 \[vowen\] 2 req, 100 prompt tok, 30 out/,
  )
})
