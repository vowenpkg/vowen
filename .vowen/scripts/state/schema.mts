import type { DatabaseSync } from 'node:sqlite'

const BUSY_TIMEOUT_MS = 5000
const BUSY_RETRY_DELAY_MS = 10

function createSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS active_edits (
      checkout    TEXT NOT NULL,
      path        TEXT NOT NULL,
      actor_id    TEXT NOT NULL,
      pid         INTEGER NOT NULL,
      timestamp   INTEGER NOT NULL,
      PRIMARY KEY (checkout, path)
    );
    CREATE INDEX IF NOT EXISTS idx_active_edits_ts ON active_edits(timestamp);
    CREATE TABLE IF NOT EXISTS offload_model (
      model    TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT '',
      enabled  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS offload_model_selection (
      provider  TEXT PRIMARY KEY,
      selection TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage_budget (
      key        TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS judgment_budget_lease (
      lease_id   TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      tokens     INTEGER NOT NULL,
      active     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_judgment_budget_started
      ON judgment_budget_lease(started_at);
    CREATE TABLE IF NOT EXISTS judgment_provider_cooldown (
      provider TEXT PRIMARY KEY,
      until_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jev_event_queue (
      event_id    TEXT PRIMARY KEY,
      task_id     TEXT,
      event_type  TEXT NOT NULL,
      source      TEXT NOT NULL,
      repository  TEXT NOT NULL,
      owner_id    TEXT,
      wake_at     INTEGER NOT NULL,
      claim_until INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_jev_event_queue_wake
      ON jev_event_queue(wake_at, claim_until);
    CREATE TABLE IF NOT EXISTS jev_event_delivery (
      event_id      TEXT PRIMARY KEY,
      claimed_at    INTEGER NOT NULL,
      claim_until   INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jev_event_dedup (
      digest          TEXT PRIMARY KEY,
      acknowledged_at INTEGER NOT NULL,
      expires_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jev_event_dedup_expiry
      ON jev_event_dedup(expires_at);
    CREATE TABLE IF NOT EXISTS jev_event_receipt (
      event_id      TEXT NOT NULL,
      action        TEXT NOT NULL,
      created_at    INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL,
      PRIMARY KEY (event_id, action, created_at)
    );
    CREATE INDEX IF NOT EXISTS idx_jev_event_receipt_created
      ON jev_event_receipt(created_at);
    CREATE TABLE IF NOT EXISTS private_repo_roster (
      owner              TEXT PRIMARY KEY,
      fetched_at         INTEGER NOT NULL,
      private_names_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS comment_voice_profile (
      user_id      TEXT PRIMARY KEY,
      rules_json   TEXT NOT NULL,
      collected_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tone_session_claim (
      key        TEXT PRIMARY KEY,
      claimed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tone_session_claim_at
      ON tone_session_claim(claimed_at);
    CREATE TABLE IF NOT EXISTS repo_push_permission (
      repo       TEXT NOT NULL,
      login      TEXT NOT NULL,
      admin      INTEGER NOT NULL,
      maintain   INTEGER NOT NULL,
      checked_at INTEGER NOT NULL,
      PRIMARY KEY (repo, login)
    );
    CREATE TABLE IF NOT EXISTS temporary_admin_push_recovery (
      repo_key    TEXT PRIMARY KEY,
      record_json TEXT NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_delivery (
      id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)
  migrateOffloadModel(db)
  migratePrivateRepoRoster(db)
}

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  ddl: string,
): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all()
  const has = rows.some(row => String(row['name']) === column)
  if (!has) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
  }
}

function migrateOffloadModel(db: DatabaseSync): void {
  ensureColumn(
    db,
    'offload_model',
    'provider',
    "provider TEXT NOT NULL DEFAULT ''",
  )
}

function migratePrivateRepoRoster(db: DatabaseSync): void {
  ensureColumn(
    db,
    'private_repo_roster',
    'public_names_json',
    'public_names_json TEXT',
  )
  ensureColumn(
    db,
    'private_repo_roster',
    'version',
    'version INTEGER NOT NULL DEFAULT 1',
  )
}

function enableVowenStateWal(db: DatabaseSync): void {
  const deadline = performance.now() + BUSY_TIMEOUT_MS
  const waitBuffer = new Int32Array(
    new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
  )
  for (;;) {
    const remaining = Math.max(0, Math.floor(deadline - performance.now()))
    db.exec(`PRAGMA busy_timeout = ${remaining}`)
    try {
      db.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      if (!isSqliteBusy(error)) {
        throw error
      }
      const delay = Math.min(BUSY_RETRY_DELAY_MS, deadline - performance.now())
      if (delay <= 0) {
        throw error
      }
      Atomics.wait(waitBuffer, 0, 0, delay)
      if (performance.now() >= deadline) {
        throw error
      }
    }
  }
}

function isSqliteBusy(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  if ('errcode' in error && typeof error.errcode === 'number') {
    return (error.errcode & 0xff) === 5
  }
  return 'code' in error && error.code === 'SQLITE_BUSY'
}

export function initializeVowenStateSchema(db: DatabaseSync): void {
  enableVowenStateWal(db)
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  db.exec('BEGIN IMMEDIATE')
  createSchema(db)
  db.exec('COMMIT')
}
