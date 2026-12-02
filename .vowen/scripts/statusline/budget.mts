import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { getVowenStateDbPath } from '../paths/runtime.mts'
import { budgetConfigPaths, parseBudgetConfig } from '../spend/claude-usage.mts'
import type { BudgetConfig } from '../spend/claude-usage.mts'

export function readNativeStatuslineBudget({
  databasePath = getVowenStateDbPath('vowen'),
  candidates = budgetConfigPaths(),
}: {
  databasePath?: string | undefined
  candidates?: string[] | undefined
} = {}): BudgetConfig | undefined {
  let database: DatabaseSync | undefined
  let result: BudgetConfig | undefined
  try {
    database = new DatabaseSync(databasePath, { readOnly: true })
    const rows = database
      .prepare('SELECT key, value_json FROM usage_budget')
      .all()
    const budget: Record<string, unknown> = {}
    for (const row of rows) {
      budget[String(row['key'])] = JSON.parse(String(row['value_json']))
    }
    if (Object.keys(budget).length > 0) {
      result = parseBudgetConfig(
        JSON.stringify({
          tiers: {
            target: budget['target'],
            stretch: budget['stretch'],
            ceiling: budget['ceiling'],
          },
          emergencyReserve: {
            monthly: budget['emergencyReserve'],
            perGrant: budget['emergencyPerGrant'],
            ttlMinutes: budget['emergencyTtlMinutes'],
          },
          privacy: { printAbsoluteFigures: budget['printAbsoluteFigures'] },
          warnEveryPct: budget['warnEveryPct'],
        }),
      )
    }
  } catch {
    // A missing or unreadable database does not hide session context.
  } finally {
    try {
      database?.close()
    } catch {
      result = undefined
    }
  }
  if (result) {
    return result
  }
  for (const candidate of candidates) {
    try {
      return parseBudgetConfig(readFileSync(candidate, 'utf8'))
    } catch {
      // An unreadable budget stays unavailable.
    }
  }
  return undefined
}
