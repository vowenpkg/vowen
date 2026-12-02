import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import {
  ACTIVE_EDIT_COLLISION_WINDOW_MS,
  PUSH_PERMISSION_TTL_MS,
  adminPushRecoveryKey,
  clearRepoPushPermissions,
  closeVowenState,
  deleteAdminPushRecovery,
  findActiveEditors,
  isAdminMergeRecoveryRecord,
  isAdminPushRecoveryRecord,
  openVowenState,
  parseAdminPushRecoveryRecord,
  readAdminPushRecovery,
  readCommentVoiceProfile,
  readOffloadModelLists,
  readOffloadModelSelection,
  readPrivateRepoRoster,
  readRepoPushPermission,
  readUsageBudget,
  reapActiveEdits,
  upsertActiveEdit,
  withAdminPushLockMutation,
  writeAdminPushRecovery,
  writeCommentVoiceProfile,
  writeOffloadModelLists,
  writeOffloadModelSelection,
  writePrivateRepoRoster,
  writeRepoPushPermission,
  writeUsageBudget,
} from '../../../../.vowen/scripts/state/db.mts'
import type {
  AdminMergeRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
  LegacyAdminPushRecoveryRecord,
} from '../../../../.vowen/scripts/state/db.mts'

const DB_MODULE_URL = new URL(
  '../../../../.vowen/scripts/state/db.mts',
  import.meta.url,
).href
const DB_PATH = fileURLToPath(DB_MODULE_URL)
const SHA1_A = 'a'.repeat(40)
const SHA1_B = 'b'.repeat(40)
const SHA256_C = 'c'.repeat(64)

function setupIsolatedState(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-state-db-test-'))
  closeVowenState()
  setPath('socket-state-dir', dir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeLegacyPushRecord(
  overrides: Partial<LegacyAdminPushRecoveryRecord> = {},
): LegacyAdminPushRecoveryRecord {
  return {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: ['temporarily-doesnt-touch-customers'],
    expectedRemoteSha: SHA1_A,
    host: 'github.com',
    operationId: 'op-push-1',
    originalProperties: {
      'temporarily-doesnt-touch-customers': null,
    },
    owner: 'Acme',
    phase: 'pushing',
    pushStarted: true,
    repo: 'Widgets',
    sourceSha: SHA1_B,
    visibility: 'private',
    ...overrides,
  }
}

function makeExplicitPushRecord(
  overrides: Partial<ExplicitAdminPushRecoveryRecord> = {},
): ExplicitAdminPushRecoveryRecord {
  return {
    ...makeLegacyPushRecord(),
    kind: 'push',
    version: 1,
    ...overrides,
  }
}

function makeMergeRecord(
  overrides: Partial<AdminMergeRecoveryRecord> = {},
): AdminMergeRecoveryRecord {
  return {
    baseBranch: 'main',
    baseRepo: 'Acme/Widgets',
    baseSha: SHA1_A,
    changedProperties: ['temporarily-doesnt-touch-customers'],
    expectedHeadSha: SHA256_C,
    host: 'github.com',
    kind: 'merge',
    operationId: 'op-merge-1',
    operationStarted: true,
    originalProperties: {
      'temporarily-doesnt-touch-customers': 'false',
    },
    owner: 'Acme',
    phase: 'merging',
    pr: 42,
    repo: 'Widgets',
    version: 1,
    visibility: 'internal',
    ...overrides,
  }
}

test('constants have expected durations', () => {
  assert.equal(ACTIVE_EDIT_COLLISION_WINDOW_MS, 300_000)
  assert.equal(PUSH_PERMISSION_TTL_MS, 300_000)
})

test('openVowenState caches DB handle, closeVowenState resets it, and schema failure closes DB', t => {
  const dir = setupIsolatedState(t)

  // Closing when nothing is cached is a safe no-op.
  closeVowenState()

  const first = openVowenState()
  const second = openVowenState()
  assert.equal(first, second)

  closeVowenState()

  // Re-opening after close returns a fresh DatabaseSync instance.
  const third = openVowenState()
  assert.notEqual(third, first)
  closeVowenState()

  // Corrupt the SQLite file so initializeVowenStateSchema throws and triggers db.close().
  const corruptDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-state-corrupt-'))
  t.after(() => {
    rmSync(corruptDir, { force: true, recursive: true })
  })
  writeFileSync(
    path.join(corruptDir, 'vowen.sqlite'),
    'not a valid sqlite database',
    'utf8',
  )
  setPath('socket-state-dir', corruptDir)
  assert.throws(() => openVowenState())

  // Restore isolated dir so subsequent operations still work cleanly.
  setPath('socket-state-dir', dir)
})

test('openVowenState supports Bun runtime branch via bun:sqlite builtin', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-state-bun-branch-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })

  const hookPath = path.join(dir, 'bun-mock-hook.mjs')
  writeFileSync(
    hookPath,
    `import process from 'node:process'
const sqlite = process.getBuiltinModule('node:sqlite')
const origGetBuiltin = process.getBuiltinModule.bind(process)
Object.defineProperty(process, 'versions', {
  configurable: true,
  value: { ...process.versions, bun: '1.2.0' },
})
process.getBuiltinModule = (id) => {
  if (id === 'bun:sqlite') {
    return { Database: sqlite.DatabaseSync }
  }
  return origGetBuiltin(id)
}
`,
    'utf8',
  )

  const script = `
import assert from 'node:assert/strict'
import { openVowenState, closeVowenState } from ${JSON.stringify(DB_MODULE_URL)}
const db = openVowenState()
assert.ok(db)
closeVowenState()
`
  const stdout = execFileSync(
    process.execPath,
    ['--import', hookPath, '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_STATE_DIR: dir,
      },
    },
  )
  assert.equal(stdout, '')
  assert.ok(DB_PATH.endsWith('db.mts'))
})

test('withAdminPushLockMutation commits on success and rolls back on throw', t => {
  setupIsolatedState(t)

  const result = withAdminPushLockMutation(() => {
    writeUsageBudget({ committed: { ok: true } })
    return 'done'
  })
  assert.equal(result, 'done')
  assert.deepEqual(readUsageBudget(), { committed: { ok: true } })

  assert.throws(
    () =>
      withAdminPushLockMutation(() => {
        writeUsageBudget({ rolledBack: { ok: false } })
        throw new Error('boom')
      }),
    /boom/,
  )
  assert.deepEqual(readUsageBudget(), { committed: { ok: true } })
})

test('active edits upsert, query within window, and reap stale rows', t => {
  setupIsolatedState(t)

  upsertActiveEdit({
    actorId: 'actor-1',
    checkout: 'vowen:main',
    path: 'src/a.ts',
    pid: 101,
    timestamp: 1000,
  })
  upsertActiveEdit({
    actorId: 'actor-2',
    checkout: 'vowen:main',
    path: 'src/a.ts',
    pid: 202,
    timestamp: 2000,
  })
  upsertActiveEdit({
    actorId: 'actor-3',
    checkout: 'vowen:main',
    path: 'src/b.ts',
    pid: 303,
    timestamp: 500,
  })

  const found = findActiveEditors('vowen:main', 'src/a.ts', 1500)
  assert.equal(found.length, 1)
  assert.equal(Object.getPrototypeOf(found[0]), null)
  assert.deepEqual(
    { ...found[0] },
    {
      actorId: 'actor-2',
      checkout: 'vowen:main',
      path: 'src/a.ts',
      pid: 202,
      timestamp: 2000,
    },
  )

  assert.deepEqual(findActiveEditors('vowen:main', 'src/a.ts', 2000), [])

  const reaped = reapActiveEdits(1000)
  assert.equal(reaped, 1)
  assert.equal(findActiveEditors('vowen:main', 'src/b.ts', 0).length, 0)
  assert.equal(findActiveEditors('vowen:main', 'src/a.ts', 0).length, 1)
})

test('offload model lists and selections round-trip and handle disabled or empty-provider rows', t => {
  setupIsolatedState(t)

  writeOffloadModelLists({
    anthropic: { ids: ['claude-sonnet', 'claude-opus'] },
    openai: { ids: ['gpt-5'] },
  })
  assert.deepEqual(readOffloadModelLists(), {
    anthropic: { ids: ['claude-sonnet', 'claude-opus'] },
    openai: { ids: ['gpt-5'] },
  })

  // Replacing a provider's list drops retired models.
  writeOffloadModelLists({
    anthropic: { ids: ['claude-haiku'] },
  })
  assert.deepEqual(readOffloadModelLists(), {
    anthropic: { ids: ['claude-haiku'] },
    openai: { ids: ['gpt-5'] },
  })

  // Insert an empty-provider row and a disabled model row directly to exercise edge branches.
  const db = openVowenState()
  db.prepare(
    'INSERT INTO offload_model (model, provider, enabled) VALUES (?, ?, ?)',
  ).run('orphan-model', '', 1)
  db.prepare(
    'INSERT INTO offload_model (model, provider, enabled) VALUES (?, ?, ?)',
  ).run('disabled-model', 'google', 0)

  assert.deepEqual(readOffloadModelLists(), {
    anthropic: { ids: ['claude-haiku'] },
    google: { ids: [] },
    openai: { ids: ['gpt-5'] },
  })

  writeOffloadModelSelection({
    anthropic: 'claude-haiku',
    openai: 'gpt-5',
  })
  assert.deepEqual(readOffloadModelSelection(), {
    anthropic: 'claude-haiku',
    openai: 'gpt-5',
  })
})

test('usage budget and private repo roster round-trip with casing and optional fields', t => {
  setupIsolatedState(t)

  writeUsageBudget({
    dailyLimit: 25,
    providers: ['anthropic', 'openai'],
  })
  assert.deepEqual(readUsageBudget(), {
    dailyLimit: 25,
    providers: ['anthropic', 'openai'],
  })

  writePrivateRepoRoster({
    owners: {
      AcmeOrg: {
        fetchedAt: 10_000,
        privateNames: ['secret-repo'],
      },
      BetaOrg: {
        fetchedAt: 20_000,
        privateNames: ['priv-a'],
        publicNames: ['pub-a'],
        version: 3,
      },
    },
  })
  assert.deepEqual(readPrivateRepoRoster(), {
    owners: {
      acmeorg: {
        fetchedAt: 10_000,
        privateNames: ['secret-repo'],
        version: 1,
      },
      betaorg: {
        fetchedAt: 20_000,
        privateNames: ['priv-a'],
        publicNames: ['pub-a'],
        version: 3,
      },
    },
  })
})

test('comment voice profile reads, writes, and rejects malformed rows', t => {
  setupIsolatedState(t)

  assert.equal(readCommentVoiceProfile('user-1'), undefined)

  writeCommentVoiceProfile({
    collectedAt: 12_345,
    rules: { tone: 'concise' },
    userId: 'user-1',
  })
  assert.deepEqual(readCommentVoiceProfile('user-1'), {
    collectedAt: 12_345,
    rules: { tone: 'concise' },
    userId: 'user-1',
  })

  // SQLite dynamic typing allows storing non-numeric collected_at in an INTEGER column.
  openVowenState()
    .prepare(
      'INSERT INTO comment_voice_profile (user_id, rules_json, collected_at) VALUES (?, ?, ?)',
    )
    .run('bad-user', '{}', 'not-a-number')
  assert.equal(readCommentVoiceProfile('bad-user'), undefined)
})

test('repo push permissions read, write with upsert, normalize case, and clear', t => {
  setupIsolatedState(t)

  assert.equal(readRepoPushPermission('Acme/Repo', 'Alice'), undefined)

  writeRepoPushPermission({
    admin: false,
    checkedAt: 100,
    login: 'Alice',
    maintain: true,
    repo: 'Acme/Repo',
  })
  assert.deepEqual(readRepoPushPermission('acme/repo', 'alice'), {
    admin: false,
    checkedAt: 100,
    login: 'alice',
    maintain: true,
    repo: 'acme/repo',
  })

  writeRepoPushPermission({
    admin: true,
    checkedAt: 200,
    login: 'ALICE',
    maintain: false,
    repo: 'ACME/REPO',
  })
  assert.deepEqual(readRepoPushPermission('Acme/Repo', 'Alice'), {
    admin: true,
    checkedAt: 200,
    login: 'alice',
    maintain: false,
    repo: 'acme/repo',
  })

  clearRepoPushPermissions()
  assert.equal(readRepoPushPermission('acme/repo', 'alice'), undefined)
})

test('admin push/merge recovery key, type guards, persistence, and validation', t => {
  setupIsolatedState(t)

  const repoKey = adminPushRecoveryKey({
    host: 'GitHub.COM',
    owner: 'Acme',
    repo: 'Widgets',
  })
  assert.equal(repoKey, 'github.com/acme/widgets')

  assert.equal(readAdminPushRecovery(repoKey), undefined)

  const legacyPush = makeLegacyPushRecord()
  assert.equal(isAdminPushRecoveryRecord(legacyPush), true)
  assert.equal(isAdminMergeRecoveryRecord(legacyPush), false)
  writeAdminPushRecovery(legacyPush)
  assert.deepEqual(readAdminPushRecovery(repoKey), legacyPush)

  const explicitPush = makeExplicitPushRecord({
    auditFallbackUsed: true,
    changedProperties: [
      'temporarily-doesnt-touch-customers',
      'disable-github-actions-security',
    ],
    originalProperties: {
      'disable-github-actions-security': 'false',
      'temporarily-doesnt-touch-customers': null,
    },
    phase: 'restoring',
  })
  writeAdminPushRecovery(explicitPush)
  assert.deepEqual(readAdminPushRecovery(repoKey), explicitPush)

  const mergeRec = makeMergeRecord({
    changedProperties: [],
    confirmedMergeSha: SHA1_B,
    followupRepoRoot: path.resolve(os.tmpdir(), 'vowen-followup'),
    originalProperties: {},
    phase: 'delivery-unknown',
  })
  assert.equal(isAdminMergeRecoveryRecord(mergeRec), true)
  assert.equal(isAdminPushRecoveryRecord(mergeRec), false)
  writeAdminPushRecovery(mergeRec)
  assert.deepEqual(readAdminPushRecovery(repoKey), mergeRec)

  deleteAdminPushRecovery(repoKey)
  assert.equal(readAdminPushRecovery(repoKey), undefined)
})

test('parseAdminPushRecoveryRecord rejects invalid payloads across push and merge contracts', () => {
  const repoKey = 'github.com/acme/widgets'

  assert.throws(
    () => parseAdminPushRecoveryRecord('not-an-object', repoKey),
    /the saved record is not an object/,
  )
  assert.throws(
    () => parseAdminPushRecoveryRecord([], repoKey),
    /the saved record is not an object/,
  )

  const invalidCases: unknown[] = [
    // Identity mismatch / non-string
    makeExplicitPushRecord({ host: 'gitlab.com' }),
    makeExplicitPushRecord({ owner: 123 as unknown as string }),
    // Invalid kind / version
    { ...makeExplicitPushRecord(), kind: 'other' },
    { ...makeExplicitPushRecord(), version: 2 },
    // Invalid push delivery state
    makeExplicitPushRecord({ sourceSha: 'short' }),
    makeExplicitPushRecord({ expectedRemoteSha: 'z'.repeat(40) }),
    makeExplicitPushRecord({ branch: '' }),
    makeExplicitPushRecord({ operationId: 99 as unknown as string }),
    makeExplicitPushRecord({ pushStarted: 'yes' as unknown as boolean }),
    // Invalid push protection state
    makeExplicitPushRecord({ auditFallbackUsed: true }),
    makeExplicitPushRecord({ visibility: 'secret' as 'private' }),
    makeExplicitPushRecord({ phase: 'merging' as 'pushing' }),
    makeExplicitPushRecord({
      changedProperties: ['unknown-prop'],
      originalProperties: { 'unknown-prop': null },
    }),
    makeExplicitPushRecord({
      changedProperties: [
        'temporarily-doesnt-touch-customers',
        'temporarily-doesnt-touch-customers',
      ],
      originalProperties: { 'temporarily-doesnt-touch-customers': null },
    }),
    makeExplicitPushRecord({
      originalProperties: {
        'temporarily-doesnt-touch-customers': 42 as unknown as string,
      },
    }),
    makeExplicitPushRecord({
      originalProperties: {
        extra: null,
        'temporarily-doesnt-touch-customers': null,
      },
    }),
    // Invalid merge identity / PR state
    { ...makeMergeRecord(), version: 2 },
    makeMergeRecord({ pr: 0 }),
    makeMergeRecord({ pr: 1.5 }),
    makeMergeRecord({ baseBranch: '' }),
    makeMergeRecord({ baseRepo: 'other/repo' }),
    // Invalid merge operation state
    makeMergeRecord({ followupRepoRoot: '' }),
    makeMergeRecord({ followupRepoRoot: '/tmp/\u0001bad' }),
    makeMergeRecord({ followupRepoRoot: 'relative/path' }),
    makeMergeRecord({ followupRepoRoot: '/tmp/foo/../bar' }),
    makeMergeRecord({
      confirmedMergeSha: SHA1_B,
      operationStarted: false,
    }),
    makeMergeRecord({
      confirmedMergeSha: 'invalid-sha',
      operationStarted: true,
    }),
    // Invalid merge protection phase
    makeMergeRecord({
      changedProperties: [],
      originalProperties: {},
      phase: 'enabling-review-exemption',
    }),
    makeMergeRecord({
      changedProperties: [],
      originalProperties: {},
      phase: 'enabling-audit-exemption',
    }),
    makeMergeRecord({
      phase: 'pushing' as 'merging',
    }),
  ]

  for (const candidate of invalidCases) {
    assert.throws(
      () => parseAdminPushRecoveryRecord(candidate, repoKey),
      /do not match the recovery contract/,
    )
  }

  // Also ensure valid merge phases with non-empty changedProperties succeed.
  for (const phase of [
    'enabling-review-exemption',
    'enabling-audit-exemption',
    'restoration-pending',
    'restoring',
  ] as const) {
    const valid = makeMergeRecord({ phase })
    assert.deepEqual(parseAdminPushRecoveryRecord(valid, repoKey), valid)
  }
})
