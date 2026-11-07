import process from 'node:process'
import { parseArgs } from 'node:util'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  buildLedgerReport,
  formatLedgerReport,
} from './spend/ledger-report.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getDefaultLogger()

export async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      harness: { type: 'string' },
      days: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  const harness = values.harness
  if (
    harness !== undefined &&
    harness !== 'codex' &&
    harness !== 'claude' &&
    harness !== 'unknown'
  ) {
    throw new Error(
      'Spend context is invalid. Where: --harness. Saw: unsupported harness; wanted codex, claude, or unknown. Fix: select the active harness.',
    )
  }
  const windowDays = values.days === undefined ? 30 : Number(values.days)
  if (!Number.isSafeInteger(windowDays) || windowDays < 1) {
    throw new Error(
      'Spend window is invalid. Where: --days. Saw: invalid number; wanted positive integer. Fix: supply a positive day count.',
    )
  }
  const report = await buildLedgerReport({ harness, windowDays })
  logger.write(
    `${values.json ? JSON.stringify(report) : formatLedgerReport(report)}\n`,
  )
  if (report.codex?.error) {
    process.exitCode = 1
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Report active-harness account quota and keel ledger usage.',
  help: 'Usage: pnpm run spend-usage [--harness codex|claude|unknown] [--days N] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
