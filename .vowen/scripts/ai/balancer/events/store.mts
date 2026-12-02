import type { DatabaseSync } from 'node:sqlite'

import { openVowenState } from '../../../state/db.mts'
import type {
  EventAction,
  OrchestrationEvent,
  QueuedEventReference,
} from './types.mts'

export const EVENT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000
export const EVENT_DELIVERY_CLAIM_TTL_MS = 60 * 1000
export const EVENT_STORE_MAX_ENTRIES = 1000

export interface EventStoreOptions {
  readonly database?: (() => DatabaseSync) | undefined
  readonly dedupTtlMs?: number | undefined
  readonly deliveryClaimTtlMs?: number | undefined
  readonly maxEntries?: number | undefined
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(
      `Event store configuration rejected. Where: ${name}. Saw: ${String(value)}. Wanted: a positive integer. Fix: correct the event store limit.`,
    )
  }
  return value
}

function transaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    database.exec('COMMIT')
    return result
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function rowCount(row: Record<string, unknown> | undefined): number {
  return Number(row?.['count'] ?? 0)
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function queueReference(row: Record<string, unknown>): QueuedEventReference {
  return {
    eventId: String(row['event_id']),
    ownerId: optionalText(row['owner_id']),
    repository: String(row['repository']),
    source: String(row['source']) as QueuedEventReference['source'],
    taskId: optionalText(row['task_id']),
    type: String(row['event_type']) as QueuedEventReference['type'],
    wakeAtMs: Number(row['wake_at']),
  }
}

export class EventStateStore {
  readonly #database: () => DatabaseSync
  readonly #dedupTtlMs: number
  readonly #deliveryClaimTtlMs: number
  readonly #maxEntries: number

  constructor(options: EventStoreOptions = {}) {
    this.#database = options.database ?? openVowenState
    this.#dedupTtlMs = positiveInteger(
      options.dedupTtlMs ?? EVENT_DEDUP_TTL_MS,
      'dedupTtlMs',
    )
    this.#deliveryClaimTtlMs = positiveInteger(
      options.deliveryClaimTtlMs ?? EVENT_DELIVERY_CLAIM_TTL_MS,
      'deliveryClaimTtlMs',
    )
    this.#maxEntries = positiveInteger(
      options.maxEntries ?? EVENT_STORE_MAX_ENTRIES,
      'maxEntries',
    )
  }

  hasAcknowledgedDigest(digest: string | undefined, now = Date.now()): boolean {
    if (digest === undefined) {
      return false
    }
    const database = this.#database()
    return transaction(database, () => {
      database
        .prepare('DELETE FROM jev_event_dedup WHERE expires_at <= ?')
        .run(now)
      return (
        database
          .prepare('SELECT 1 AS present FROM jev_event_dedup WHERE digest = ?')
          .get(digest) !== undefined
      )
    })
  }

  reserveDelivery(eventId: string, now = Date.now()): boolean {
    const database = this.#database()
    return transaction(database, () => {
      database
        .prepare('DELETE FROM jev_event_delivery WHERE claim_until <= ?')
        .run(now)
      const existing = database
        .prepare(
          'SELECT acknowledged FROM jev_event_delivery WHERE event_id = ?',
        )
        .get(eventId) as Record<string, unknown> | undefined
      if (existing !== undefined) {
        return false
      }
      const count = rowCount(
        database
          .prepare('SELECT COUNT(*) AS count FROM jev_event_delivery')
          .get() as Record<string, unknown> | undefined,
      )
      if (count >= this.#maxEntries) {
        return false
      }
      database
        .prepare(
          'INSERT INTO jev_event_delivery (event_id, claimed_at, claim_until, acknowledged) VALUES (?, ?, ?, 0)',
        )
        .run(eventId, now, now + this.#deliveryClaimTtlMs)
      return true
    })
  }

  acknowledgeDelivery(
    event: OrchestrationEvent,
    action: EventAction,
    now = Date.now(),
  ): void {
    const database = this.#database()
    transaction(database, () => {
      const changed = database
        .prepare(
          'UPDATE jev_event_delivery SET acknowledged = 1, claim_until = ? WHERE event_id = ? AND acknowledged = 0',
        )
        .run(now + this.#dedupTtlMs, event.id).changes
      if (changed !== 1) {
        throw new Error(
          'Event acknowledgement rejected. Where: delivery claim. Saw: no active claim. Wanted: one reserved event. Fix: wake the orchestrator and retry through the event adapter.',
        )
      }
      if (event.duplicateDigest !== undefined) {
        database
          .prepare(
            'INSERT INTO jev_event_dedup (digest, acknowledged_at, expires_at) VALUES (?, ?, ?) ON CONFLICT(digest) DO UPDATE SET acknowledged_at = excluded.acknowledged_at, expires_at = excluded.expires_at',
          )
          .run(event.duplicateDigest, now, now + this.#dedupTtlMs)
        database
          .prepare(
            'DELETE FROM jev_event_dedup WHERE rowid IN (SELECT rowid FROM jev_event_dedup ORDER BY acknowledged_at DESC, rowid DESC LIMIT -1 OFFSET ?)',
          )
          .run(this.#maxEntries)
      }
      this.#recordReceipt(database, event.id, action, 'acknowledged', now)
      this.#pruneReceipts(database)
    })
  }

  releaseDelivery(eventId: string): void {
    this.#database()
      .prepare(
        'DELETE FROM jev_event_delivery WHERE event_id = ? AND acknowledged = 0',
      )
      .run(eventId)
  }

  enqueue(
    event: OrchestrationEvent,
    wakeAtMs: number,
    maxQueueAgeMs: number,
    now = Date.now(),
  ): boolean {
    if (
      !Number.isSafeInteger(wakeAtMs) ||
      wakeAtMs < now ||
      wakeAtMs - now > maxQueueAgeMs
    ) {
      return false
    }
    const database = this.#database()
    return transaction(database, () => {
      const existing = database
        .prepare('SELECT 1 AS present FROM jev_event_queue WHERE event_id = ?')
        .get(event.id)
      if (existing !== undefined) {
        return true
      }
      const count = rowCount(
        database
          .prepare('SELECT COUNT(*) AS count FROM jev_event_queue')
          .get() as Record<string, unknown> | undefined,
      )
      if (count >= this.#maxEntries) {
        return false
      }
      database
        .prepare(
          'INSERT INTO jev_event_queue (event_id, task_id, event_type, source, repository, owner_id, wake_at, claim_until) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
        )
        .run(
          event.id,
          // oxlint-disable-next-line vowen/prefer-undefined-over-null -- SQLite bind value
          event.taskId ?? null,
          event.type,
          event.source,
          event.repository,
          // oxlint-disable-next-line vowen/prefer-undefined-over-null -- SQLite bind value
          event.ownerId ?? null,
          wakeAtMs,
        )
      this.#recordReceipt(database, event.id, 'queue', 'pending', now)
      this.#pruneReceipts(database)
      return true
    })
  }

  claimDue(now = Date.now()): readonly QueuedEventReference[] {
    const database = this.#database()
    return transaction(database, () => {
      const rows = database
        .prepare(
          'SELECT event_id, task_id, event_type, source, repository, owner_id, wake_at FROM jev_event_queue WHERE wake_at <= ? AND (claim_until IS NULL OR claim_until <= ?) ORDER BY wake_at, event_id LIMIT ?',
        )
        .all(now, now, this.#maxEntries) as Array<Record<string, unknown>>
      const claimUntil = now + this.#deliveryClaimTtlMs
      const claim = database.prepare(
        'UPDATE jev_event_queue SET claim_until = ? WHERE event_id = ? AND (claim_until IS NULL OR claim_until <= ?)',
      )
      const claimed: QueuedEventReference[] = []
      for (const row of rows) {
        if (claim.run(claimUntil, String(row['event_id']), now).changes === 1) {
          claimed.push(queueReference(row))
        }
      }
      return claimed
    })
  }

  acknowledgeQueued(eventId: string, now = Date.now()): boolean {
    const database = this.#database()
    return transaction(database, () => {
      const changed = database
        .prepare('DELETE FROM jev_event_queue WHERE event_id = ?')
        .run(eventId).changes
      if (changed === 1) {
        this.#recordReceipt(
          database,
          eventId,
          'wake-orchestrator',
          'acknowledged',
          now,
        )
        this.#pruneReceipts(database)
      }
      return changed === 1
    })
  }

  releaseQueued(eventId: string): void {
    this.#database()
      .prepare(
        'UPDATE jev_event_queue SET claim_until = NULL WHERE event_id = ?',
      )
      .run(eventId)
  }

  receiptCount(): number {
    return rowCount(
      this.#database()
        .prepare('SELECT COUNT(*) AS count FROM jev_event_receipt')
        .get() as Record<string, unknown> | undefined,
    )
  }

  #recordReceipt(
    database: DatabaseSync,
    eventId: string,
    action: EventAction,
    status: 'acknowledged' | 'pending',
    now: number,
  ): void {
    database
      .prepare(
        'INSERT OR REPLACE INTO jev_event_receipt (event_id, action, created_at, acknowledged) VALUES (?, ?, ?, ?)',
      )
      .run(eventId, action, now, status === 'acknowledged' ? 1 : 0)
  }

  #pruneReceipts(database: DatabaseSync): void {
    database
      .prepare(
        'DELETE FROM jev_event_receipt WHERE rowid IN (SELECT rowid FROM jev_event_receipt ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)',
      )
      .run(this.#maxEntries)
  }
}
