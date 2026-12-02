import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import { openVowenState } from '../../state/db.mts'
import { JudgmentError } from './errors.mts'
import { JUDGMENT_MAX_COOLDOWN_MS } from './policy.mts'

const JUDGMENT_PROVIDER = 'typesafe'

export interface JudgmentBudgetLease {
  readonly commit: (actualTokens: number) => void
  readonly release: () => void
}

export interface JudgmentBudgetOptions {
  readonly dailyTokens?: number | undefined
  readonly database?: (() => DatabaseSync) | undefined
  readonly leaseId?: (() => string) | undefined
  readonly leaseTtlMs?: number | undefined
  readonly maxConcurrent?: number | undefined
  readonly maxCooldownMs?: number | undefined
  readonly minuteRequests?: number | undefined
  readonly minuteTokens?: number | undefined
  readonly now?: (() => number) | undefined
}

function utcDayStart(timestamp: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

function numericRow(
  row: Record<string, unknown> | undefined,
  key: string,
): number {
  const value = Number(row?.[key] ?? 0)
  return Number.isFinite(value) ? value : 0
}

function transaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec('BEGIN IMMEDIATE')
  try {
    const value = operation()
    database.exec('COMMIT')
    return value
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function validTokenCount(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new JudgmentError('invalid_request')
  }
  return Math.ceil(value)
}

function positiveLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new JudgmentError('invalid_request')
  }
  return value
}

export function createJudgmentBudget(options: JudgmentBudgetOptions = {}) {
  const database = options.database ?? openVowenState
  const leaseId = options.leaseId ?? crypto.randomUUID
  const now = options.now ?? Date.now
  const leaseTtlMs = positiveLimit(options.leaseTtlMs ?? 15_000)
  const maxConcurrent = positiveLimit(options.maxConcurrent ?? 2)
  const maxCooldownMs = positiveLimit(
    options.maxCooldownMs ?? JUDGMENT_MAX_COOLDOWN_MS,
  )
  const minuteRequests = positiveLimit(options.minuteRequests ?? 30)
  const minuteTokens = positiveLimit(options.minuteTokens ?? 250_000)
  const dailyTokens = positiveLimit(options.dailyTokens ?? 5_000_000)

  function reserve(estimatedTokens: number): JudgmentBudgetLease {
    const tokens = validTokenCount(estimatedTokens)
    const current = now()
    const id = leaseId()
    const db = database()
    transaction(db, () => {
      const dayStart = utcDayStart(current)
      db.prepare('DELETE FROM judgment_budget_lease WHERE started_at < ?').run(
        dayStart,
      )
      db.prepare(
        'UPDATE judgment_budget_lease SET active = 0 WHERE active = 1 AND expires_at <= ?',
      ).run(current)
      const active = numericRow(
        db
          .prepare(
            'SELECT COUNT(*) AS count FROM judgment_budget_lease WHERE active = 1',
          )
          .get() as Record<string, unknown> | undefined,
        'count',
      )
      const minute = db
        .prepare(
          'SELECT COUNT(*) AS requests, COALESCE(SUM(tokens), 0) AS tokens FROM judgment_budget_lease WHERE started_at > ?',
        )
        .get(current - 60_000) as Record<string, unknown> | undefined
      const day = db
        .prepare(
          'SELECT COALESCE(SUM(tokens), 0) AS tokens FROM judgment_budget_lease WHERE started_at >= ?',
        )
        .get(dayStart) as Record<string, unknown> | undefined
      if (
        active >= maxConcurrent ||
        numericRow(minute, 'requests') >= minuteRequests ||
        numericRow(minute, 'tokens') + tokens > minuteTokens ||
        numericRow(day, 'tokens') + tokens > dailyTokens
      ) {
        throw new JudgmentError('budget_exhausted')
      }
      db.prepare(
        'INSERT INTO judgment_budget_lease (lease_id, started_at, expires_at, tokens, active) VALUES (?, ?, ?, ?, 1)',
      ).run(id, current, current + leaseTtlMs, tokens)
    })
    let settled = false
    function commit(actualTokens: number): void {
      if (settled) {
        return
      }
      const actual = validTokenCount(actualTokens)
      const leaseDatabase = database()
      transaction(leaseDatabase, () => {
        leaseDatabase
          .prepare(
            'UPDATE judgment_budget_lease SET tokens = ?, active = 0 WHERE lease_id = ?',
          )
          .run(actual, id)
      })
      settled = true
    }
    function release(): void {
      if (settled) {
        return
      }
      const leaseDatabase = database()
      transaction(leaseDatabase, () => {
        leaseDatabase
          .prepare('DELETE FROM judgment_budget_lease WHERE lease_id = ?')
          .run(id)
      })
      settled = true
    }
    return {
      __proto__: null,
      commit,
      release,
    } as unknown as JudgmentBudgetLease
  }
  function remainingCooldownMs(): number | undefined {
    const current = now()
    const db = database()
    return transaction(db, () => {
      db.prepare(
        'DELETE FROM judgment_provider_cooldown WHERE provider = ? AND until_at <= ?',
      ).run(JUDGMENT_PROVIDER, current)
      const row = db
        .prepare(
          'SELECT until_at FROM judgment_provider_cooldown WHERE provider = ?',
        )
        .get(JUDGMENT_PROVIDER) as Record<string, unknown> | undefined
      const untilAt = numericRow(row, 'until_at')
      return untilAt > current ? untilAt - current : undefined
    })
  }

  function startCooldown(durationMs: number): number {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      throw new JudgmentError('invalid_request')
    }
    const duration = Math.min(Math.ceil(durationMs), maxCooldownMs)
    const current = now()
    const untilAt = current + duration
    const db = database()
    transaction(db, () => {
      db.prepare(
        'INSERT INTO judgment_provider_cooldown (provider, until_at) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET until_at = MAX(until_at, excluded.until_at)',
      ).run(JUDGMENT_PROVIDER, untilAt)
    })
    return duration
  }

  return { __proto__: null, remainingCooldownMs, reserve, startCooldown }
}

export type JudgmentBudget = ReturnType<typeof createJudgmentBudget>
