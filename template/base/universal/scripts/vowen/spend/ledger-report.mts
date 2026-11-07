import { detectSpendHarness } from './harness.mts'
import type { SpendHarness } from './harness.mts'
import {
  formatCodexAccountUsage,
  readCodexAccountUsage,
} from './codex-account.mts'
import type { CodexAccountUsage } from './codex-account.mts'
/**
 * @file Reads the balancer's usage ledger beside the signed-in account, so one
 *   answer covers both what ran and whether those tokens bill marginal money.
 */

import {
  promptTokensOf,
  readLedgerEntries,
  totalsByRung,
} from '../ai/balancer/usage-ledger.mts'
import {
  buildSavingsReport,
  formatSavingsSummary,
} from '../ai-balancer-savings.mts'
import { billsMarginalMoney, readAccountIdentity } from './claude-usage.mts'

import type { LedgerTotals } from '../ai/balancer/usage-ledger.mts'
import type { SavingsReport } from '../ai-balancer-savings.mts'

const MS_PER_DAY = 86_400_000

export interface LedgerReport {
  readonly harness?: SpendHarness | undefined
  readonly codex?: CodexAccountUsage | undefined
  readonly billsMarginalMoney: boolean | undefined
  readonly billingType: string | undefined
  readonly rows: readonly LedgerTotals[]
  readonly savings?: SavingsReport | undefined
  readonly seatTier: string | undefined
  readonly windowDays: number
}

export interface LedgerReportOptions {
  readonly harness?: SpendHarness | undefined
  readonly readCodexUsage?: (() => Promise<CodexAccountUsage>) | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly now?: number | undefined
  readonly profilePath?: string | undefined
  readonly windowDays?: number | undefined
}

export async function buildLedgerReport(
  options?: LedgerReportOptions | undefined,
): Promise<LedgerReport> {
  const opts = { __proto__: null, ...options } as LedgerReportOptions
  const windowDays = opts.windowDays ?? 30
  const now = opts.now ?? Date.now()
  const since = new Date(now - Math.max(windowDays, 30) * MS_PER_DAY)
  const entries = readLedgerEntries({
    env: opts.env,
    homeDir: opts.homeDir,
    since,
  })
  const reportFloor = now - windowDays * MS_PER_DAY
  const savingsFloor = now - 30 * MS_PER_DAY
  const reportEntries = entries.filter(entry => {
    const at = typeof entry.at === 'string' ? Date.parse(entry.at) : Number.NaN
    return Number.isFinite(at) && at >= reportFloor && at <= now
  })
  const savingsEntries = entries.filter(entry => {
    const at = typeof entry.at === 'string' ? Date.parse(entry.at) : Number.NaN
    return !Number.isFinite(at) || at >= savingsFloor
  })
  const harness = detectSpendHarness({ env: opts.env, harness: opts.harness })
  const codex =
    harness === 'codex'
      ? await (opts.readCodexUsage ?? readCodexAccountUsage)()
      : undefined
  const identity =
    harness !== 'claude'
      ? undefined
      : await (opts.profilePath === undefined
          ? readAccountIdentity()
          : readAccountIdentity(opts.profilePath))
  const rows = [...totalsByRung(reportEntries).values()].toSorted(
    (a, b) => promptTokensOf(b) - promptTokensOf(a),
  )
  return {
    harness,
    ...(codex ? { codex } : {}),
    billingType: identity?.billingType,
    billsMarginalMoney:
      harness === 'claude' ? billsMarginalMoney(identity) : undefined,
    rows,
    savings: buildSavingsReport(savingsEntries, { now }),
    seatTier: identity?.seatTier,
    windowDays,
  }
}

function thousands(value: number): string {
  return value.toLocaleString('en-US')
}

export function formatLedgerReport(report: LedgerReport): string {
  const lines =
    report.harness === 'codex' && report.codex
      ? [...formatCodexAccountUsage(report.codex), '']
      : report.harness === 'unknown'
        ? [
            'Active harness: unknown. Select --harness codex or --harness claude for account quota.',
            '',
          ]
        : [
            `Claude seat: ${report.seatTier ?? 'unknown'} (${report.billingType ?? 'unknown'}), ` +
              `bills marginal money: ${report.billsMarginalMoney ? 'yes' : 'no'}`,
            '',
          ]
  if (!report.rows.length) {
    lines.push(
      `No balancer usage recorded in the last ${report.windowDays} days.`,
      'The ledger fills as the balancer serves requests; an empty one means it',
      'has not served any since the ledger landed, not that nothing ran.',
    )
    if (report.savings) {
      lines.push('', formatSavingsSummary(report.savings))
    }
    return lines.join('\n')
  }
  lines.push(`Balancer usage, last ${report.windowDays} days:`, '')
  for (const row of report.rows) {
    lines.push(
      `  ${row.provider}/${row.wireModel} [${row.credential}] ` +
        `${thousands(row.requests)} req, ${thousands(promptTokensOf(row))} prompt tok, ` +
        `${thousands(row.outputTokens)} out`,
    )
  }
  if (report.savings) {
    lines.push('', formatSavingsSummary(report.savings))
  }
  return lines.join('\n')
}
