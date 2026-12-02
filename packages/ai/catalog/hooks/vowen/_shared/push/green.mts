import path from 'node:path'

import { normalizePath } from '../normalize-path.mts'

import { openVowenState } from '../../../../../../../.vowen/scripts/state/db.mts'

export type PendingPushDelivery =
  | 'attempting'
  | 'delivered'
  | 'not-delivered'
  | 'unknown'

export interface PendingPush {
  branch: string
  delivery: PendingPushDelivery
  protectionsRestored: boolean | null
  sha: string
  verificationPolicy: string
}

// SQLite NULL records an unconfirmed protection outcome. Undefined cannot
// distinguish that durable state from a missing field.
// oxlint-disable-next-line vowen/prefer-undefined-over-null -- NULL is the persisted unknown state.
export const UNKNOWN_PROTECTION_STATE = null

export interface PendingPushRecordOptions {
  delivery?: PendingPushDelivery | undefined
  protectionsRestored?: boolean | null | undefined
}

export interface PendingPushUpdateConfig {
  branch: string
  delivery: PendingPushDelivery
  protectionsRestored: boolean | null
  repoDir: string
  sha: string
}

function pendingPushDb() {
  const db = openVowenState()
  db.exec(`CREATE TABLE IF NOT EXISTS pending_push_green (
    repo TEXT PRIMARY KEY,
    sha TEXT NOT NULL,
    branch TEXT NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS pending_push_green_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL,
    sha TEXT NOT NULL,
    branch TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'delivered',
    protections_restored INTEGER DEFAULT 1,
    verification_policy TEXT NOT NULL DEFAULT 'focused-tests',
    UNIQUE (repo, sha, branch)
  )`)
  db.exec(`INSERT OR IGNORE INTO pending_push_green_queue
    (repo, sha, branch, delivery, protections_restored, verification_policy)
    SELECT repo, sha, branch, 'delivered', 1, 'focused-tests'
    FROM pending_push_green`)
  db.exec('DELETE FROM pending_push_green')
  return db
}

function pendingPushKey(repoDir: string): string {
  return normalizePath(path.resolve(repoDir))
}

function readPendingPushRow(row: Record<string, unknown>): PendingPush {
  const protectionValue = row['protections_restored']
  return {
    branch: String(row['branch']),
    delivery: String(row['delivery']) as PendingPushDelivery,
    protectionsRestored:
      protectionValue === UNKNOWN_PROTECTION_STATE
        ? UNKNOWN_PROTECTION_STATE
        : Number(protectionValue) === 1,
    sha: String(row['sha']),
    verificationPolicy: String(row['verification_policy']),
  }
}

export function readPendingPush(repoDir: string): PendingPush | undefined {
  const row = pendingPushDb()
    .prepare(
      'SELECT sha, branch, delivery, protections_restored, verification_policy FROM pending_push_green_queue WHERE repo = ? ORDER BY id LIMIT 1',
    )
    .get(pendingPushKey(repoDir))
  return row ? readPendingPushRow(row) : undefined
}

export function recordPendingPush(
  repoDir: string,
  sha: string,
  branch: string,
  options: PendingPushRecordOptions = {},
): void {
  const cfg = {
    __proto__: null,
    ...options,
  } as PendingPushRecordOptions
  const { delivery = 'delivered', protectionsRestored = true } = cfg
  const repo = pendingPushKey(repoDir)
  if (delivery === 'delivered' && protectionsRestored === true) {
    pendingPushDb()
      .prepare(`DELETE FROM pending_push_green_queue
        WHERE repo = ? AND branch = ? AND delivery = 'delivered'
          AND protections_restored = 1 AND sha <> ?`)
      .run(repo, branch, sha)
  }
  pendingPushDb()
    .prepare(`INSERT INTO pending_push_green_queue
      (repo, sha, branch, delivery, protections_restored, verification_policy)
      VALUES (?, ?, ?, ?, ?, 'focused-tests')
      ON CONFLICT(repo, sha, branch) DO UPDATE SET
        delivery = excluded.delivery,
        protections_restored = excluded.protections_restored,
        verification_policy = excluded.verification_policy`)
    .run(
      repo,
      sha,
      branch,
      delivery,
      protectionsRestored === UNKNOWN_PROTECTION_STATE
        ? UNKNOWN_PROTECTION_STATE
        : Number(protectionsRestored),
    )
}

export function updatePendingPush(config: PendingPushUpdateConfig): void {
  const cfg = {
    __proto__: null,
    ...config,
  } as PendingPushUpdateConfig
  const { branch, delivery, protectionsRestored, repoDir, sha } = cfg
  const result = pendingPushDb()
    .prepare(`UPDATE pending_push_green_queue
      SET delivery = ?, protections_restored = ?
      WHERE repo = ? AND sha = ? AND branch = ?`)
    .run(
      delivery,
      protectionsRestored === UNKNOWN_PROTECTION_STATE
        ? UNKNOWN_PROTECTION_STATE
        : Number(protectionsRestored),
      pendingPushKey(repoDir),
      sha,
      branch,
    )
  if (Number(result.changes) !== 1) {
    throw new Error(
      `No pending receipt for ${sha} on ${branch}; preserve the delivery outcome and inspect the Vowen state database.`,
    )
  }
}

export function recordPushAttempt(
  repoDir: string,
  sha: string,
  branch: string,
): void {
  recordPendingPush(repoDir, sha, branch, {
    delivery: 'attempting',
    protectionsRestored: UNKNOWN_PROTECTION_STATE,
  })
}

export function recordDeliveredPush(
  repoDir: string,
  sha: string,
  branch: string,
): void {
  recordPendingPush(repoDir, sha, branch, {
    delivery: 'delivered',
    protectionsRestored: true,
  })
}

export function clearPendingPush(
  repoDir: string,
  sha: string,
  expectedBranch?: string | undefined,
): void {
  const db = pendingPushDb()
  const repo = pendingPushKey(repoDir)
  if (expectedBranch === undefined) {
    db.prepare(
      'DELETE FROM pending_push_green_queue WHERE repo = ? AND sha = ?',
    ).run(repo, sha)
    return
  }
  db.prepare(
    'DELETE FROM pending_push_green_queue WHERE repo = ? AND sha = ? AND branch = ?',
  ).run(repo, sha, expectedBranch)
}
