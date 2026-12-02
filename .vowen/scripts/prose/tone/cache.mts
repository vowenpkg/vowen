import crypto from 'node:crypto'

import { openVowenState } from '../../state/db.mts'

import type { DatabaseSync } from 'node:sqlite'

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000

export class ToneSessionCache {
  readonly #database: () => DatabaseSync
  readonly #maxEntries: number
  readonly #now: () => number
  readonly #ttlMs: number

  constructor(
    options: {
      readonly database?: DatabaseSync | undefined
      readonly maxEntries?: number | undefined
      readonly now?: (() => number) | undefined
      readonly ttlMs?: number | undefined
    } = {},
  ) {
    const database = options.database
    this.#database = database === undefined ? openVowenState : () => database
    this.#maxEntries = options.maxEntries ?? 256
    this.#now = options.now ?? Date.now
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  }

  claim(key: string): boolean {
    const digest = crypto.createHash('sha256').update(key).digest('hex')
    let database: DatabaseSync | undefined
    let transaction = false
    try {
      database = this.#database()
      database.exec('BEGIN IMMEDIATE')
      transaction = true
      const now = this.#now()
      const claimed = database
        .prepare(
          `INSERT INTO tone_session_claim (key, claimed_at)
           VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET claimed_at = excluded.claimed_at
           WHERE tone_session_claim.claimed_at <= ?
           RETURNING key`,
        )
        .get(digest, now, now - this.#ttlMs)
      database
        .prepare(
          `DELETE FROM tone_session_claim
           WHERE key IN (
             SELECT key FROM tone_session_claim
             ORDER BY claimed_at DESC, key
             LIMIT -1 OFFSET ?
           )`,
        )
        .run(this.#maxEntries)
      database.exec('COMMIT')
      return claimed !== undefined
    } catch {
      if (database !== undefined && transaction) {
        try {
          database.exec('ROLLBACK')
        } catch {
          return false
        }
      }
      return false
    }
  }
}

export class ToneRequestCoordinator {
  #active: AbortController | undefined

  begin(): AbortSignal {
    this.#active?.abort()
    this.#active = new AbortController()
    return this.#active.signal
  }

  cancel(): void {
    this.#active?.abort()
    this.#active = undefined
  }
}
