import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { describe } from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import {
  ToneRequestCoordinator,
  ToneSessionCache,
} from '../../../../../.vowen/scripts/prose/tone/cache.mts'
import { closeVowenState } from '../../../../../.vowen/scripts/state/db.mts'

function createInMemoryClaimDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE tone_session_claim (
      key        TEXT PRIMARY KEY,
      claimed_at INTEGER NOT NULL
    );
  `)
  return db
}

describe('ToneSessionCache', () => {
  test('claims new keys, blocks duplicates within TTL, and re-claims after TTL expiry', () => {
    const db = createInMemoryClaimDb()
    let currentTime = 1_000_000
    const cache = new ToneSessionCache({
      database: db,
      now: () => currentTime,
      ttlMs: 500,
    })

    assert.equal(cache.claim('session-a'), true)
    assert.equal(cache.claim('session-a'), false)

    currentTime += 499
    assert.equal(cache.claim('session-a'), false)

    currentTime += 1
    assert.equal(cache.claim('session-a'), true)
    assert.equal(cache.claim('session-a'), false)
  })

  test('evicts oldest entries beyond maxEntries', () => {
    const db = createInMemoryClaimDb()
    let currentTime = 100
    const cache = new ToneSessionCache({
      database: db,
      maxEntries: 2,
      now: () => currentTime,
      ttlMs: 10_000,
    })

    assert.equal(cache.claim('k1'), true)
    currentTime += 10
    assert.equal(cache.claim('k2'), true)
    currentTime += 10
    assert.equal(cache.claim('k3'), true)

    const countRow = db
      .prepare('SELECT COUNT(*) AS count FROM tone_session_claim')
      .get() as { count: number }
    assert.equal(countRow.count, 2)

    // k2 and k3 remain claimed; k1 was evicted so claiming it again succeeds.
    assert.equal(cache.claim('k2'), false)
    assert.equal(cache.claim('k3'), false)
    currentTime += 10
    assert.equal(cache.claim('k1'), true)
  })

  test('uses default openVowenState database when database option is omitted', t => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tone-cache-'))
    closeVowenState()
    setPath('socket-state-dir', stateDir)
    t.after(() => {
      closeVowenState()
      clearPath('socket-state-dir')
      rmSync(stateDir, { force: true, recursive: true })
    })

    const cache = new ToneSessionCache()
    assert.equal(cache.claim('default-db-session'), true)
    assert.equal(cache.claim('default-db-session'), false)
  })

  test('returns false and rolls back safely on SQLite errors', () => {
    const executed: string[] = []
    const failingPrepareDb = {
      exec(sql: string) {
        executed.push(sql)
      },
      prepare() {
        throw new Error('prepare failed')
      },
    } as unknown as DatabaseSync

    const cache1 = new ToneSessionCache({
      database: failingPrepareDb,
      now: () => 1,
    })
    assert.equal(cache1.claim('x'), false)
    assert.deepEqual(executed, ['BEGIN IMMEDIATE', 'ROLLBACK'])

    const failingRollbackDb = {
      exec(sql: string) {
        if (sql === 'ROLLBACK') {
          throw new Error('rollback failed')
        }
      },
      prepare() {
        throw new Error('prepare failed')
      },
    } as unknown as DatabaseSync

    const cache2 = new ToneSessionCache({
      database: failingRollbackDb,
      now: () => 1,
    })
    assert.equal(cache2.claim('y'), false)

    const failingBeginDb = {
      exec(sql: string) {
        executed.push(`begin:${sql}`)
        throw new Error('begin failed')
      },
    } as unknown as DatabaseSync

    const cache3 = new ToneSessionCache({
      database: failingBeginDb,
      now: () => 1,
    })
    assert.equal(cache3.claim('z'), false)
    assert.equal(executed.includes('begin:ROLLBACK'), false)
  })
})

describe('ToneRequestCoordinator', () => {
  test('aborts prior active request on begin and clears on cancel', () => {
    const coordinator = new ToneRequestCoordinator()

    // Cancelling before any begin is a safe no-op.
    coordinator.cancel()

    const first = coordinator.begin()
    assert.equal(first.aborted, false)

    const second = coordinator.begin()
    assert.equal(first.aborted, true)
    assert.equal(second.aborted, false)

    coordinator.cancel()
    assert.equal(second.aborted, true)

    // Subsequent cancel is also a safe no-op.
    coordinator.cancel()
  })
})
