import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { initializeVowenStateSchema } from '../../../../.vowen/scripts/state/schema.mts'

const EXPECTED_TABLES = [
  'active_edits',
  'comment_voice_profile',
  'jev_event_dedup',
  'jev_event_delivery',
  'jev_event_queue',
  'jev_event_receipt',
  'judgment_budget_lease',
  'judgment_provider_cooldown',
  'local_delivery',
  'offload_model',
  'offload_model_selection',
  'private_repo_roster',
  'repo_push_permission',
  'temporary_admin_push_recovery',
  'tone_session_claim',
  'usage_budget',
]

const EXPECTED_INDEXES = [
  'idx_active_edits_ts',
  'idx_jev_event_dedup_expiry',
  'idx_jev_event_queue_wake',
  'idx_jev_event_receipt_created',
  'idx_judgment_budget_started',
  'idx_tone_session_claim_at',
]

function makeTempDb(t: test.TestContext): DatabaseSync {
  const dir = mkdtempSync(path.join(tmpdir(), 'vowen-state-schema-'))
  const db = new DatabaseSync(path.join(dir, 'state.db'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return db
}

function createFakeDb(onExec: (sql: string) => void): DatabaseSync {
  return {
    exec: onExec,
    prepare() {
      return { all: () => [] }
    },
  } as unknown as DatabaseSync
}

test('initializeVowenStateSchema creates all tables, indexes, and enables WAL idempotently', t => {
  const db = makeTempDb(t)
  initializeVowenStateSchema(db)
  initializeVowenStateSchema(db)

  const journalRow = db.prepare('PRAGMA journal_mode').get() as {
    journal_mode: string
  }
  assert.equal(journalRow.journal_mode, 'wal')

  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map(row => String(row['name']))
  assert.deepEqual(tables, EXPECTED_TABLES)

  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map(row => String(row['name']))
  assert.deepEqual(indexes, EXPECTED_INDEXES)
})

test('initializeVowenStateSchema migrates legacy offload_model and private_repo_roster columns', t => {
  const db = makeTempDb(t)
  db.exec(`
    CREATE TABLE offload_model (
      model TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL
    );
    INSERT INTO offload_model (model, enabled) VALUES ('gpt-test', 1);
    CREATE TABLE private_repo_roster (
      owner TEXT PRIMARY KEY,
      fetched_at INTEGER NOT NULL,
      private_names_json TEXT NOT NULL
    );
    INSERT INTO private_repo_roster (owner, fetched_at, private_names_json)
      VALUES ('octocat', 12345, '["secret"]');
  `)

  initializeVowenStateSchema(db)

  const offloadCols = db
    .prepare('PRAGMA table_info(offload_model)')
    .all()
    .map(row => String(row['name']))
  assert.equal(offloadCols.includes('provider'), true)

  const offloadRow = db
    .prepare('SELECT model, provider, enabled FROM offload_model')
    .get() as { enabled: number; model: string; provider: string }
  assert.deepEqual(
    { ...offloadRow },
    {
      enabled: 1,
      model: 'gpt-test',
      provider: '',
    },
  )

  const rosterCols = db
    .prepare('PRAGMA table_info(private_repo_roster)')
    .all()
    .map(row => String(row['name']))
  assert.equal(rosterCols.includes('public_names_json'), true)
  assert.equal(rosterCols.includes('version'), true)

  const rosterRow = db
    .prepare(
      'SELECT owner, fetched_at, private_names_json, public_names_json, version FROM private_repo_roster',
    )
    .get() as {
    fetched_at: number
    owner: string
    private_names_json: string
    public_names_json: string | null
    version: number
  }
  assert.deepEqual(
    { ...rosterRow },
    {
      fetched_at: 12_345,
      owner: 'octocat',
      private_names_json: '["secret"]',
      public_names_json: null,
      version: 1,
    },
  )
})

test('enableVowenStateWal retries on SQLITE_BUSY and succeeds when contention clears', t => {
  const times = [1000, 1000, 1001, 1011, 1011]
  let idx = 0
  t.mock.method(performance, 'now', () => times[idx++] ?? 1011)

  let walAttempts = 0
  const db = createFakeDb(sql => {
    if (sql === 'PRAGMA journal_mode = WAL') {
      walAttempts += 1
      if (walAttempts === 1) {
        throw { code: 'SQLITE_BUSY' }
      }
    }
  })

  initializeVowenStateSchema(db)
  assert.equal(walAttempts, 2)
})

test('enableVowenStateWal throws immediately for non-busy errors', () => {
  const nonBusyErrors: unknown[] = [
    null,
    'string error',
    new Error('generic failure'),
    { errcode: 1 },
    { errcode: 'not-a-number', code: 'SQLITE_ERROR' },
  ]

  for (const thrown of nonBusyErrors) {
    const db = createFakeDb(sql => {
      if (sql === 'PRAGMA journal_mode = WAL') {
        throw thrown
      }
    })

    assert.throws(
      () => initializeVowenStateSchema(db),
      err => err === thrown,
    )
  }
})

test('enableVowenStateWal throws when busy deadline is already reached before waiting', t => {
  const times = [1000, 1000, 6000]
  let idx = 0
  t.mock.method(performance, 'now', () => times[idx++] ?? 6000)

  const busyError = { code: 'SQLITE_BUSY' }
  const db = createFakeDb(sql => {
    if (sql === 'PRAGMA journal_mode = WAL') {
      throw busyError
    }
  })

  assert.throws(
    () => initializeVowenStateSchema(db),
    err => err === busyError,
  )
})

test('enableVowenStateWal throws when busy deadline expires during wait', t => {
  const times = [1000, 1000, 5999, 6000]
  let idx = 0
  t.mock.method(performance, 'now', () => times[idx++] ?? 6000)

  // Extended SQLITE_BUSY_RECOVERY errcode (5 | 0x100 = 261)
  const busyError = { errcode: 261 }
  const db = createFakeDb(sql => {
    if (sql === 'PRAGMA journal_mode = WAL') {
      throw busyError
    }
  })

  assert.throws(
    () => initializeVowenStateSchema(db),
    err => err === busyError,
  )
})
