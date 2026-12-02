/*
 * @file The consolidated Vowen runtime-state DB — one SQLite file for all
 *   Vowen state, replacing the `_state/*.json` files and adding the
 *   active-edits collision ledger. `node:sqlite` (built-in, Node 22+), WAL
 *   mode so readers can run alongside the serialized writers in many
 *   checkouts. File mode 0600, matching `_state/`'s owner-only posture.
 *   Tables:
 *
 *   - `active_edits (checkout, path, actor_id, pid, timestamp)` — the active-
 *     edits collision ledger. `checkout` is `{repo-name}:{branch-or-worktree}`
 *     (e.g. `vowen:main`, `vowen-cli:wt-foo`) so two repos at the
 *     same branch never false-collide; `path` is the file relative to the
 *     checkout root.
 *   - `offload_model (model, provider, enabled)` — the offload model lists (each
 *     enabled model is offloadable). `provider` is stored rather than derived
 *     from the id: a provider whose ids are not prefixed with its own name
 *     would otherwise round-trip into the wrong list.
 *   - `offload_model_selection (provider, selection)` — the selected model per
 *     provider. The provider primary key enforces one selected per provider.
 *   - `usage_budget (key, value_json)` — the AI spend budget, as key-value rows.
 *   - `judgment_budget_lease` — global typed-judgment request and token leases.
 *   - `judgment_provider_cooldown` — global provider overload backoff.
 *   - `private_repo_roster (owner, fetched_at, private_names_json)` — the private
 *     repo roster, one row per owner.
 */

import { mkdirSync } from 'node:fs'
import nodePath from 'node:path'
import process from 'node:process'

import type { DatabaseSync } from 'node:sqlite'

import { getVowenStateDbPath } from '../paths/runtime.mts'
import { initializeVowenStateSchema } from './schema.mts'
import { isPlainStateRecord } from './util.mts'

// The collision window for the active-edits ledger: a file another live actor
// wrote within this window is blocked for editing on the primary checkout.
// One constant, used by every hook that queries the ledger.
export const ACTIVE_EDIT_COLLISION_WINDOW_MS = 5 * 60 * 1000

// One DB handle per process. Opened lazily on first use; the schema is created
// idempotently so a first-run and a re-open produce the same tables.
let cachedDb: DatabaseSync | undefined

/**
 * Close the process-cached handle so the NEXT open re-resolves the DB path.
 *
 * The path comes from `getVowenStateDbPath()`, so a test that redirects it
 * with `setPath('socket-state-dir', …)` or `setPath('socket-user-dir', …)` and
 * calls this gets a real SQLite file under that temp home rather than the
 * operator's own state. Without the reset the first open would pin the path
 * for the whole process.
 */
export function closeVowenState(): void {
  if (cachedDb) {
    cachedDb.close()
    cachedDb = undefined
  }
}

// `_state` is the vowen home's durable-private-config store, top-level rather
// than under `_vowen`, which holds clones and binaries. the local runtime owns
// the whole resolution chain — setPath('socket-state-dir', …), then the
// VOWEN_STATE_DIR env var, then $VOWEN_HOME/_state, then ~/.vowen/_state —
// so a test's redirect reaches it; that is what closeVowenState re-resolves
// against. Hand-joining the segments here would honor only the last of those
// four and skip normalizePath.
function dbPath(): string {
  return getVowenStateDbPath('vowen')
}

export function openVowenState(): DatabaseSync {
  if (cachedDb) {
    return cachedDb
  }
  const filePath = dbPath()
  // The state dir does not exist until something writes into it; without this
  // the first open throws ENOENT on a fresh machine.
  mkdirSync(nodePath.dirname(filePath), { mode: 0o700, recursive: true })
  // Reached at call time, never at module scope. `node:sqlite`/`bun:sqlite`
  // both carry a native binding, and a V8 startup snapshot cannot serialize
  // one: loading it while --build-snapshot runs fails with "Unknown external
  // reference". Any hook that imports this module goes into the snapshotted
  // pack, so the builtin has to be resolved after deserialization rather than
  // during the build.
  //
  // Bun does not back `node:sqlite` — a caller running in-process under Bun
  // (no subprocess involved, so the e2e tier's node-binary spawn can't reach
  // it) needs `bun:sqlite`'s `Database` instead, which is API-compatible with
  // `DatabaseSync` for every method this file calls (`exec`,
  // `prepare().run/get/all`, `close`).
  const DatabaseSync = process.versions['bun']
    ? (
        process.getBuiltinModule('bun:sqlite') as unknown as {
          Database: new (path: string) => DatabaseSync
        }
      ).Database
    : process.getBuiltinModule('node:sqlite').DatabaseSync
  const db = new DatabaseSync(filePath)
  try {
    initializeVowenStateSchema(db)
  } catch (error) {
    // Closing rolls back any active schema transaction and releases its lock.
    db.close()
    throw error
  }
  cachedDb = db
  return db
}

export function withAdminPushLockMutation<T>(operation: () => T): T {
  const db = openVowenState()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * One active-edit row: the current editor of a file on a checkout.
 */
export interface ActiveEdit {
  checkout: string
  path: string
  actorId: string
  pid: number
  timestamp: number
}

/**
 * Record that `actorId` (pid `pid`) edited `path` on `checkout` at
 * `timestamp` (ms epoch). `INSERT OR REPLACE` — the latest editor wins.
 */
export function upsertActiveEdit(edit: ActiveEdit): void {
  const db = openVowenState()
  db.prepare(
    'INSERT OR REPLACE INTO active_edits (checkout, path, actor_id, pid, timestamp) VALUES (?, ?, ?, ?, ?)',
  ).run(edit.checkout, edit.path, edit.actorId, edit.pid, edit.timestamp)
}

/**
 * The live editors of `path` on `checkout` whose edit is within `sinceMs`, the
 * ms epoch of the window's start. Empty when no live editor is editing.
 */
export function findActiveEditors(
  checkout: string,
  path: string,
  sinceMs: number,
): ActiveEdit[] {
  const db = openVowenState()
  const rows = db
    .prepare(
      'SELECT checkout, path, actor_id, pid, timestamp FROM active_edits WHERE checkout = ? AND path = ? AND timestamp > ?',
    )
    .all(checkout, path, sinceMs)
  return rows.map((r: Record<string, unknown>) => ({
    __proto__: null,
    actorId: String(r['actor_id']),
    checkout: String(r['checkout']),
    path: String(r['path']),
    pid: Number(r['pid']),
    timestamp: Number(r['timestamp']),
  }))
}

/**
 * Delete active-edit rows older than `beforeMs` (stale entries a dead actor
 * left). Returns the count deleted.
 */
export function reapActiveEdits(beforeMs: number): number {
  const db = openVowenState()
  const info = db
    .prepare('DELETE FROM active_edits WHERE timestamp < ?')
    .run(beforeMs)
  return Number(info.changes)
}

/**
 * The offload model lists: provider → array of enabled model ids.
 */
export function readOffloadModelLists(): Record<string, { ids: string[] }> {
  const db = openVowenState()
  const out: Record<string, { ids: string[] }> = {}
  // The lists live in offload_model (enabled models), not the selection table.
  // Selections are separate; build the lists from offload_model. Insertion
  // order is the cycle order the picker steps through, so rowid ordering is
  // load-bearing, not cosmetic.
  const modelRows = db
    .prepare(
      'SELECT model, provider, enabled FROM offload_model ORDER BY rowid',
    )
    .all()
  for (const r of modelRows as Array<Record<string, unknown>>) {
    const model = String(r['model'])
    const provider = String(r['provider'] ?? '')
    if (!provider) {
      continue
    }
    if (!out[provider]) {
      out[provider] = { ids: [] }
    }
    if (Number(r['enabled']) === 1) {
      out[provider]!.ids.push(model)
    }
  }
  return out
}

/**
 * The offload model selection: provider → the selected model id.
 */
export function readOffloadModelSelection(): Record<string, string> {
  const db = openVowenState()
  const rows = db
    .prepare('SELECT provider, selection FROM offload_model_selection')
    .all()
  const out: Record<string, string> = {}
  for (const r of rows as Array<Record<string, unknown>>) {
    out[String(r['provider'])] = String(r['selection'])
  }
  return out
}

/**
 * The AI usage budget. Returns the full
 * structure.
 */
export function readUsageBudget(): Record<string, unknown> {
  const db = openVowenState()
  const rows = db.prepare('SELECT key, value_json FROM usage_budget').all()
  const out: Record<string, unknown> = {}
  for (const r of rows as Array<Record<string, unknown>>) {
    out[String(r['key'])] = JSON.parse(String(r['value_json']))
  }
  return out
}

/**
 * The private repo roster. Returns
 * `{ owners: { <owner>: { fetchedAt, privateNames } } }`.
 */
export function readPrivateRepoRoster(): {
  owners: Record<
    string,
    {
      fetchedAt: number
      privateNames: string[]
      publicNames?: string[] | undefined
      version?: number | undefined
    }
  >
} {
  const db = openVowenState()
  const rows = db
    .prepare(
      'SELECT owner, fetched_at, private_names_json, public_names_json, version FROM private_repo_roster',
    )
    .all()
  const out: {
    owners: Record<
      string,
      {
        fetchedAt: number
        privateNames: string[]
        publicNames?: string[] | undefined
        version?: number | undefined
      }
    >
  } = { owners: {} }
  for (const r of rows as Array<Record<string, unknown>>) {
    const publicNamesJson = r['public_names_json']
    out.owners[String(r['owner'])] = {
      fetchedAt: Number(r['fetched_at']),
      privateNames: JSON.parse(String(r['private_names_json'])),
      ...(publicNamesJson !== null
        ? { publicNames: JSON.parse(String(publicNamesJson)) }
        : {}),
      version: Number(r['version']),
    }
  }
  return out
}

/**
 * How long a push-permission answer is trusted before it is re-probed.
 *
 * Cached permissions select the route. Each admin transaction verifies live
 * permission before changing repository properties.
 */
export const PUSH_PERMISSION_TTL_MS = 5 * 60 * 1000

/**
 * A cached answer to "may this operator push to this repo's protected trunk".
 */
export interface RepoPushPermission {
  admin: boolean
  checkedAt: number
  login: string
  maintain: boolean
  repo: string
}

/**
 * The cached permission for `repo` and `login`, or undefined when absent.
 *
 * Keyed by BOTH, because one checkout can be pushed by different accounts (a
 * personal login and a bot) and an answer about one says nothing about the
 * other.
 */
export function readRepoPushPermission(
  repo: string,
  login: string,
): RepoPushPermission | undefined {
  const db = openVowenState()
  const row = db
    .prepare(
      'SELECT repo, login, admin, maintain, checked_at FROM repo_push_permission WHERE repo = ? AND login = ?',
    )
    .get(repo.toLowerCase(), login.toLowerCase()) as
    | Record<string, unknown>
    | undefined
  if (!row) {
    return undefined
  }
  return {
    admin: Number(row['admin']) === 1,
    checkedAt: Number(row['checked_at']),
    login: String(row['login']),
    maintain: Number(row['maintain']) === 1,
    repo: String(row['repo']),
  }
}

/**
 * Record a push-permission probe result.
 */
export function writeRepoPushPermission(permission: RepoPushPermission): void {
  const db = openVowenState()
  db.prepare(
    `INSERT INTO repo_push_permission (repo, login, admin, maintain, checked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(repo, login) DO UPDATE SET
       admin = excluded.admin,
       maintain = excluded.maintain,
       checked_at = excluded.checked_at`,
  ).run(
    permission.repo.toLowerCase(),
    permission.login.toLowerCase(),
    permission.admin ? 1 : 0,
    permission.maintain ? 1 : 0,
    permission.checkedAt,
  )
}

/**
 * Drop every cached push permission. For tests, and for an operator whose
 * access changed and who does not want to wait out the TTL.
 */
export function clearRepoPushPermissions(): void {
  openVowenState().exec('DELETE FROM repo_push_permission')
}

/**
 * Write the offload model lists into the DB. A list REPLACES that provider's
 * rows.
 */
export function writeOffloadModelLists(
  lists: Record<string, { ids: string[] }>,
): void {
  const db = openVowenState()
  const providers = Object.keys(lists)
  for (let i = 0, { length } = providers; i < length; i += 1) {
    const provider = providers[i]!
    const { ids } = lists[provider]!
    // Replace the provider's rows: a refreshed list that dropped a retired
    // model must not leave it behind for the caret to cycle onto.
    db.prepare('DELETE FROM offload_model WHERE provider = ?').run(provider)
    for (const model of ids) {
      db.prepare(
        'INSERT OR REPLACE INTO offload_model (model, provider, enabled) VALUES (?, ?, ?)',
      ).run(model, provider, 1)
    }
  }
}

/**
 * Write the offload model selection into the DB.
 */
export function writeOffloadModelSelection(
  selection: Record<string, string>,
): void {
  const db = openVowenState()
  for (const [provider, model] of Object.entries(selection)) {
    db.prepare(
      'INSERT OR REPLACE INTO offload_model_selection (provider, selection) VALUES (?, ?)',
    ).run(provider, model)
  }
}

/**
 * Write the AI usage budget into the DB.
 */
export function writeUsageBudget(budget: Record<string, unknown>): void {
  const db = openVowenState()
  for (const [key, value] of Object.entries(budget)) {
    db.prepare(
      'INSERT OR REPLACE INTO usage_budget (key, value_json) VALUES (?, ?)',
    ).run(key, JSON.stringify(value))
  }
}

/**
 * Write the private repo roster into the DB.
 */
export function writePrivateRepoRoster(roster: {
  owners: Record<
    string,
    {
      fetchedAt: number
      privateNames: string[]
      publicNames?: string[] | undefined
      version?: number | undefined
    }
  >
}): void {
  const db = openVowenState()
  for (const [
    owner,
    { fetchedAt, privateNames, publicNames, version },
  ] of Object.entries(roster.owners)) {
    db.prepare(
      'INSERT OR REPLACE INTO private_repo_roster (owner, fetched_at, private_names_json, public_names_json, version) VALUES (?, ?, ?, ?, ?)',
    ).run(
      // Every reader looks the owner up by `owner.toLowerCase()`, and `owner`
      // is the primary key. Storing the caller's casing verbatim writes a row
      // no reader finds, and a mixed-case refresh adds a SECOND row for the
      // same owner rather than replacing the one readers use.
      owner.toLowerCase(),
      fetchedAt,
      JSON.stringify(privateNames),
      // SQL NULL is `null` at the bind API; undefined is not accepted there.
      // oxlint-disable-next-line vowen/prefer-undefined-over-null -- sqlite bind value
      publicNames ? JSON.stringify(publicNames) : null,
      version ?? 1,
    )
  }
}

export interface CommentVoiceProfile {
  userId: string
  rules: Record<string, unknown>
  collectedAt: number
}

export function readCommentVoiceProfile(
  userId: string,
): CommentVoiceProfile | undefined {
  const db = openVowenState()
  const row = db
    .prepare(
      'SELECT user_id, rules_json, collected_at FROM comment_voice_profile WHERE user_id = ?',
    )
    .get(userId) as Record<string, unknown> | undefined
  if (
    !row ||
    typeof row['rules_json'] !== 'string' ||
    typeof row['collected_at'] !== 'number'
  ) {
    return undefined
  }
  return {
    collectedAt: Number(row['collected_at']),
    rules: JSON.parse(String(row['rules_json'])),
    userId: String(row['user_id']),
  }
}

export function writeCommentVoiceProfile(profile: CommentVoiceProfile): void {
  const db = openVowenState()
  db.prepare(
    'INSERT OR REPLACE INTO comment_voice_profile (user_id, rules_json, collected_at) VALUES (?, ?, ?)',
  ).run(profile.userId, JSON.stringify(profile.rules), profile.collectedAt)
}

export type AdminPushRecoveryPhase =
  | 'enabling-review-exemption'
  | 'enabling-audit-exemption'
  | 'pushing'
  | 'restoring'
  | 'restoration-pending'
  | 'delivery-unknown'

export type AdminMergeRecoveryPhase =
  | 'enabling-review-exemption'
  | 'enabling-audit-exemption'
  | 'merging'
  | 'restoring'
  | 'restoration-pending'
  | 'delivery-unknown'

interface AdminPushRecoveryFields {
  auditFallbackUsed: boolean
  branch: string
  changedProperties: string[]
  expectedRemoteSha: string
  host: string
  operationId: string
  originalProperties: Record<string, string | null>
  owner: string
  phase: AdminPushRecoveryPhase
  pushStarted: boolean
  repo: string
  sourceSha: string
  visibility: 'internal' | 'private' | 'public'
}

export interface LegacyAdminPushRecoveryRecord extends AdminPushRecoveryFields {
  kind?: undefined
  version?: undefined
}

export interface ExplicitAdminPushRecoveryRecord extends AdminPushRecoveryFields {
  kind: 'push'
  version: 1
}

export interface AdminMergeRecoveryRecord {
  baseBranch: string
  baseRepo: string
  baseSha: string
  changedProperties: string[]
  expectedHeadSha: string
  host: string
  kind: 'merge'
  operationId: string
  operationStarted: boolean
  originalProperties: Record<string, string | null>
  owner: string
  phase: AdminMergeRecoveryPhase
  pr: number
  repo: string
  version: 1
  visibility: 'internal' | 'private' | 'public'
  confirmedMergeSha?: string | undefined
  followupRepoRoot?: string | undefined
}

export type AdminPushRecoveryRecord =
  | LegacyAdminPushRecoveryRecord
  | ExplicitAdminPushRecoveryRecord
  | AdminMergeRecoveryRecord

export function adminPushRecoveryKey(config: {
  host: string
  owner: string
  repo: string
}): string {
  return `${config.host.toLowerCase()}/${config.owner.toLowerCase()}/${config.repo.toLowerCase()}`
}

function isRecoverySha(value: unknown): value is string {
  // Git object IDs are SHA-1 (40 hex chars) or SHA-256 (64 hex chars).
  return (
    typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(value)
  )
}

function isVisibility(
  value: unknown,
): value is 'internal' | 'private' | 'public' {
  return value === 'internal' || value === 'private' || value === 'public'
}

function hasRecoveryIdentity(
  value: Record<string, unknown>,
  repoKey: string,
): boolean {
  return (
    typeof value['host'] === 'string' &&
    typeof value['owner'] === 'string' &&
    typeof value['repo'] === 'string' &&
    adminPushRecoveryKey({
      host: value['host'],
      owner: value['owner'],
      repo: value['repo'],
    }) === repoKey
  )
}

function hasSavedProperties(
  value: Record<string, unknown>,
  allowed: readonly string[],
  allowEmpty = false,
): boolean {
  const changed = value['changedProperties']
  const originals = value['originalProperties']
  return (
    Array.isArray(changed) &&
    (allowEmpty || changed.length > 0) &&
    changed.every(
      property => typeof property === 'string' && allowed.includes(property),
    ) &&
    new Set(changed).size === changed.length &&
    isPlainStateRecord(originals) &&
    Object.keys(originals).length === changed.length &&
    changed.every(
      property =>
        typeof property === 'string' &&
        Object.hasOwn(originals, property) &&
        (originals[property] === null ||
          typeof originals[property] === 'string'),
    )
  )
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

const PUSH_RECOVERY_PHASES: readonly string[] = [
  'enabling-review-exemption',
  'enabling-audit-exemption',
  'pushing',
  'restoring',
  'restoration-pending',
  'delivery-unknown',
]

const PUSH_RECOVERY_PROPERTIES = [
  'temporarily-doesnt-touch-customers',
  'disable-github-actions-security',
] as const

const MERGE_RECOVERY_PHASES: readonly string[] = [
  'enabling-review-exemption',
  'enabling-audit-exemption',
  'merging',
  'restoring',
  'restoration-pending',
  'delivery-unknown',
]

function hasPushRecordVersion(value: Record<string, unknown>): boolean {
  return (
    (value['kind'] === undefined && value['version'] === undefined) ||
    (value['kind'] === 'push' && value['version'] === 1)
  )
}

function hasPushDeliveryState(value: Record<string, unknown>): boolean {
  return (
    isRecoverySha(value['sourceSha']) &&
    isRecoverySha(value['expectedRemoteSha']) &&
    typeof value['branch'] === 'string' &&
    value['branch'].length > 0 &&
    typeof value['operationId'] === 'string' &&
    typeof value['pushStarted'] === 'boolean'
  )
}

function hasPushProtectionState(value: Record<string, unknown>): boolean {
  return (
    typeof value['auditFallbackUsed'] === 'boolean' &&
    Array.isArray(value['changedProperties']) &&
    value['auditFallbackUsed'] ===
      value['changedProperties'].includes('disable-github-actions-security') &&
    isVisibility(value['visibility']) &&
    PUSH_RECOVERY_PHASES.includes(String(value['phase'])) &&
    hasSavedProperties(value, PUSH_RECOVERY_PROPERTIES, true)
  )
}

function isPushRecoveryRecord(
  value: unknown,
  repoKey: string,
): value is LegacyAdminPushRecoveryRecord | ExplicitAdminPushRecoveryRecord {
  return (
    isPlainStateRecord(value) &&
    hasPushRecordVersion(value) &&
    hasRecoveryIdentity(value, repoKey) &&
    hasPushDeliveryState(value) &&
    hasPushProtectionState(value)
  )
}

function hasMergeRecordIdentity(
  value: Record<string, unknown>,
  repoKey: string,
): boolean {
  return (
    value['kind'] === 'merge' &&
    value['version'] === 1 &&
    hasRecoveryIdentity(value, repoKey)
  )
}

function hasMergePullRequestState(value: Record<string, unknown>): boolean {
  return (
    typeof value['pr'] === 'number' &&
    Number.isSafeInteger(value['pr']) &&
    value['pr'] > 0 &&
    typeof value['baseBranch'] === 'string' &&
    value['baseBranch'].length > 0 &&
    typeof value['baseRepo'] === 'string' &&
    value['baseRepo'].toLowerCase() ===
      `${String(value['owner'])}/${String(value['repo'])}`.toLowerCase()
  )
}

function hasMergeFollowupRoot(value: Record<string, unknown>): boolean {
  const repoRoot = value['followupRepoRoot']
  return (
    repoRoot === undefined ||
    (typeof repoRoot === 'string' &&
      repoRoot.length > 0 &&
      !/[\u0000-\u001f\u007f]/u.test(repoRoot) &&
      nodePath.isAbsolute(repoRoot) &&
      nodePath.resolve(repoRoot) === repoRoot)
  )
}

function hasMergeOperationState(value: Record<string, unknown>): boolean {
  const confirmedMergeSha = value['confirmedMergeSha']
  return (
    typeof value['operationId'] === 'string' &&
    typeof value['operationStarted'] === 'boolean' &&
    hasMergeFollowupRoot(value) &&
    isRecoverySha(value['expectedHeadSha']) &&
    isRecoverySha(value['baseSha']) &&
    (confirmedMergeSha === undefined || isRecoverySha(confirmedMergeSha)) &&
    (confirmedMergeSha === undefined || value['operationStarted'] === true)
  )
}

function hasMergeProtectionPhase(value: Record<string, unknown>): boolean {
  return (
    isVisibility(value['visibility']) &&
    MERGE_RECOVERY_PHASES.includes(String(value['phase'])) &&
    hasSavedProperties(value, PUSH_RECOVERY_PROPERTIES, true) &&
    isStringArray(value['changedProperties']) &&
    hasValidMergeProtectionPhase(value)
  )
}

function hasValidMergeProtectionPhase(value: Record<string, unknown>): boolean {
  const changedProperties = value['changedProperties']
  if (!Array.isArray(changedProperties)) {
    return false
  }
  if (changedProperties.length === 0) {
    return (
      value['phase'] !== 'enabling-review-exemption' &&
      value['phase'] !== 'enabling-audit-exemption'
    )
  }
  return (
    value['phase'] === 'delivery-unknown' ||
    value['phase'] === 'enabling-review-exemption' ||
    value['phase'] === 'enabling-audit-exemption' ||
    value['phase'] === 'merging' ||
    value['phase'] === 'restoration-pending' ||
    value['phase'] === 'restoring'
  )
}

function isMergeRecoveryRecord(
  value: unknown,
  repoKey: string,
): value is AdminMergeRecoveryRecord {
  return (
    isPlainStateRecord(value) &&
    hasMergeRecordIdentity(value, repoKey) &&
    hasMergePullRequestState(value) &&
    hasMergeOperationState(value) &&
    hasMergeProtectionPhase(value)
  )
}

export function parseAdminPushRecoveryRecord(
  parsed: unknown,
  repoKey: string,
): AdminPushRecoveryRecord {
  if (!isPlainStateRecord(parsed)) {
    throw new Error(
      `Admin protection recovery state is invalid. Where: ${repoKey}. Saw: the saved record is not an object. Fix: inspect the row and restore only its supported properties before clearing it.`,
    )
  }
  if (
    isPushRecoveryRecord(parsed, repoKey) ||
    isMergeRecoveryRecord(parsed, repoKey)
  ) {
    return parsed
  }
  throw new Error(
    `Admin protection recovery state is invalid. Where: ${repoKey}. Saw: the saved operation, identity, phase, or values do not match the recovery contract. Fix: inspect the row and restore only its supported properties before clearing it.`,
  )
}

export function isAdminMergeRecoveryRecord(
  record: AdminPushRecoveryRecord,
): record is AdminMergeRecoveryRecord {
  return record.kind === 'merge'
}

export function isAdminPushRecoveryRecord(
  record: AdminPushRecoveryRecord,
): record is LegacyAdminPushRecoveryRecord | ExplicitAdminPushRecoveryRecord {
  return record.kind !== 'merge'
}

export function readAdminPushRecovery(
  repoKey: string,
): AdminPushRecoveryRecord | undefined {
  const row = openVowenState()
    .prepare(
      'SELECT record_json FROM temporary_admin_push_recovery WHERE repo_key = ?',
    )
    .get(repoKey) as Record<string, unknown> | undefined
  if (!row) {
    return undefined
  }
  const parsed: unknown = JSON.parse(String(row['record_json']))
  return parseAdminPushRecoveryRecord(parsed, repoKey)
}

export function writeAdminPushRecovery(record: AdminPushRecoveryRecord): void {
  const db = openVowenState()
  const repoKey = adminPushRecoveryKey(record)
  const validated = parseAdminPushRecoveryRecord(record, repoKey)
  db.prepare(
    `INSERT INTO temporary_admin_push_recovery (repo_key, record_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(repo_key) DO UPDATE SET
       record_json = excluded.record_json,
       updated_at = excluded.updated_at`,
  ).run(repoKey, JSON.stringify(validated), Date.now())
}

export function deleteAdminPushRecovery(repoKey: string): void {
  openVowenState()
    .prepare('DELETE FROM temporary_admin_push_recovery WHERE repo_key = ?')
    .run(repoKey)
}
