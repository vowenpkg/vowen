import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  AdminMergeRecoveryRecord,
  AdminPushRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
  LegacyAdminPushRecoveryRecord,
} from '../../../../../../../.vowen/scripts/state/db.mts'
import {
  adminPushRecoveryKey,
  closeVowenState,
  openVowenState,
} from '../../../../../../../.vowen/scripts/state/db.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../../.vowen/scripts/paths/runtime.mts'
import type { AdminPushDestination } from '../../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminPushRepository } from '../../../../../../../.vowen/scripts/github/admin/push/github.mts'
import {
  AdminPushPermissionError,
  assertRepositoryPolicy,
  repositoryMatchesDestination,
  runAdminPushTransaction,
} from '../../../../../../../.vowen/scripts/github/admin/push/transaction/run.mts'
import type {
  AdminPushTransactionInput,
  AdminPushTransactionPorts,
} from '../../../../../../../.vowen/scripts/github/admin/push/transaction/run.mts'

const SOURCE_SHA = '1'.repeat(40)
const REMOTE_SHA = '2'.repeat(40)
const MERGE_SHA = '3'.repeat(40)
const EMPTY_SHA = '0'.repeat(40)
const APPROVAL = 'Allow custom-property exemption bypass'

function makeDestination(
  overrides: Partial<AdminPushDestination> = {},
): AdminPushDestination {
  return {
    host: 'github.com',
    owner: 'acme',
    pushUrl: 'https://github.com/acme/widget.git',
    repo: 'widget',
    ...overrides,
  }
}

function makeRepository(
  overrides: Partial<AdminPushRepository> = {},
): AdminPushRepository {
  const visibility = overrides.visibility ?? 'private'
  return {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'acme',
    properties: {
      'ce-projects': 'false',
      'disable-github-actions-security': 'false',
      'doesnt-touch-customers': 'true',
      'temporarily-doesnt-touch-customers':
        visibility === 'public' ? 'false' : 'true',
      ...overrides.properties,
    },
    repo: 'widget',
    visibility,
    ...overrides,
    // Keep merged properties when overrides.properties was provided.
    ...(overrides.properties
      ? {
          properties: {
            'ce-projects': 'false',
            'disable-github-actions-security': 'false',
            'doesnt-touch-customers': 'true',
            'temporarily-doesnt-touch-customers':
              visibility === 'public' ? 'false' : 'true',
            ...overrides.properties,
          },
        }
      : {}),
  }
}

function makePushRecoveryRecord(
  overrides: Partial<ExplicitAdminPushRecoveryRecord> = {},
): ExplicitAdminPushRecoveryRecord {
  return {
    auditFallbackUsed: true,
    branch: 'main',
    changedProperties: ['disable-github-actions-security'],
    expectedRemoteSha: REMOTE_SHA,
    host: 'github.com',
    kind: 'push',
    operationId: 'op-prev-1',
    originalProperties: { 'disable-github-actions-security': 'false' },
    owner: 'acme',
    phase: 'pushing',
    pushStarted: true,
    repo: 'widget',
    sourceSha: SOURCE_SHA,
    version: 1,
    visibility: 'private',
    ...overrides,
  }
}

function makeMergeRecoveryRecord(
  overrides: Partial<AdminMergeRecoveryRecord> = {},
): AdminMergeRecoveryRecord {
  return {
    baseBranch: 'main',
    baseRepo: 'acme/widget',
    baseSha: REMOTE_SHA,
    changedProperties: ['disable-github-actions-security'],
    expectedHeadSha: SOURCE_SHA,
    host: 'github.com',
    kind: 'merge',
    operationId: 'merge-op-1',
    operationStarted: true,
    originalProperties: { 'disable-github-actions-security': 'false' },
    owner: 'acme',
    phase: 'merging',
    pr: 42,
    repo: 'widget',
    version: 1,
    visibility: 'private',
    ...overrides,
  }
}

interface HarnessOptions {
  branch?: string | undefined
  headSha?: string | undefined
  initialRecovery?: AdminPushRecoveryRecord | undefined
  remoteSha?: string | undefined
  repository?: AdminPushRepository | undefined
}

function setupHarness(
  t: test.TestContext,
  options: HarnessOptions = {},
): {
  deletedKeys: string[]
  lockReleased: () => boolean
  patchedHistory: Array<Readonly<Record<string, string | null>>>
  ports: AdminPushTransactionPorts
  pushCalls: Array<Parameters<AdminPushTransactionPorts['push']>[0]>
  repoRoot: string
  savedRecords: AdminPushRecoveryRecord[]
  setRemoteSha: (sha: string | undefined) => void
  setRepository: (repo: AdminPushRepository) => void
  tempDir: string
} {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-admin-push-tx-'))
  const stateDir = path.join(tempDir, 'state')
  const repoRoot = path.join(tempDir, 'repo')
  closeVowenState()
  setPath('socket-state-dir', stateDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tempDir, { recursive: true, force: true })
  })

  let repository = options.repository ?? makeRepository()
  let remoteSha =
    'remoteSha' in options
      ? options.remoteSha
      : (REMOTE_SHA as string | undefined)
  let released = false
  let opCounter = 0
  const recoveryStore = new Map<string, AdminPushRecoveryRecord>()
  if (options.initialRecovery) {
    recoveryStore.set(
      adminPushRecoveryKey(options.initialRecovery),
      options.initialRecovery,
    )
  }
  const savedRecords: AdminPushRecoveryRecord[] = []
  const deletedKeys: string[] = []
  const patchedHistory: Array<Readonly<Record<string, string | null>>> = []
  const pushCalls: Array<Parameters<AdminPushTransactionPorts['push']>[0]> = []

  const ports: AdminPushTransactionPorts = {
    acquireLock() {
      return {
        release() {
          released = true
        },
      }
    },
    deleteRecovery(key) {
      deletedKeys.push(key)
      recoveryStore.delete(key)
    },
    newOperationId() {
      opCounter += 1
      return `op-${opCounter}`
    },
    patchProperties(properties) {
      patchedHistory.push(properties)
      repository = {
        ...repository,
        properties: { ...repository.properties, ...properties },
      }
    },
    async prepareRepository() {
      return repository
    },
    push(config) {
      pushCalls.push(config)
      remoteSha = config.sourceSha
      return { code: 0, stderr: '', stdout: '' }
    },
    readBranch() {
      return options.branch ?? 'main'
    },
    readHead() {
      return options.headSha ?? SOURCE_SHA
    },
    readPreparationRemoteSha() {
      return Promise.resolve(remoteSha)
    },
    readRecovery(key) {
      return recoveryStore.get(key)
    },
    readRemoteSha() {
      return remoteSha
    },
    readRepository() {
      return repository
    },
    saveRecovery(record) {
      savedRecords.push(record)
      recoveryStore.set(adminPushRecoveryKey(record), record)
    },
    async verifyPullRequestProtection() {},
    verifyPushHead() {},
  }

  return {
    deletedKeys,
    lockReleased: () => released,
    patchedHistory,
    ports,
    pushCalls,
    repoRoot,
    savedRecords,
    setRemoteSha(sha) {
      remoteSha = sha
    },
    setRepository(next) {
      repository = next
    },
    tempDir,
  }
}

function makeInput(
  repoRoot: string,
  overrides: Partial<AdminPushTransactionInput> = {},
): AdminPushTransactionInput {
  return {
    customPropertyExemptionApproval: APPROVAL,
    destination: makeDestination(),
    repoRoot,
    ...overrides,
  }
}

test('AdminPushPermissionError formats diagnostic message', () => {
  const err = new AdminPushPermissionError('acme', 'widget')
  assert.equal(err.name, 'AdminPushPermissionError')
  assert.match(err.message, /acme\/widget/)
  assert.match(err.message, /permissions\.admin is false/)
})

test('repositoryMatchesDestination compares host, owner, and repo case-insensitively', () => {
  const repo = makeRepository({
    host: 'GitHub.COM',
    owner: 'Acme',
    repo: 'Widget',
  })
  assert.equal(
    repositoryMatchesDestination(
      repo,
      makeDestination({ host: 'github.com', owner: 'acme', repo: 'widget' }),
    ),
    true,
  )
  assert.equal(
    repositoryMatchesDestination(
      repo,
      makeDestination({ host: 'ghe.example.com' }),
    ),
    false,
  )
  assert.equal(
    repositoryMatchesDestination(repo, makeDestination({ owner: 'other' })),
    false,
  )
  assert.equal(
    repositoryMatchesDestination(repo, makeDestination({ repo: 'other' })),
    false,
  )
})

test('assertRepositoryPolicy validates admin, baseline properties, and review exemption', () => {
  assert.throws(
    () => assertRepositoryPolicy(makeRepository({ admin: false })),
    AdminPushPermissionError,
  )

  assert.throws(
    () =>
      assertRepositoryPolicy(
        makeRepository({ properties: { 'ce-projects': 'true' } }),
      ),
    /Required enterprise baseline is not active/,
  )

  assert.throws(
    () =>
      assertRepositoryPolicy(
        makeRepository({
          properties: { 'disable-github-actions-security': null },
        }),
      ),
    /Repository workflow-audit setting is unset/,
  )

  assert.throws(
    () =>
      assertRepositoryPolicy(
        makeRepository({
          properties: { 'doesnt-touch-customers': null },
        }),
      ),
    /Customer-data classification is unset/,
  )

  assert.throws(
    () =>
      assertRepositoryPolicy(
        makeRepository({
          properties: { 'temporarily-doesnt-touch-customers': 'true' },
          visibility: 'public',
        }),
      ),
    /Temporary customer exemption is outside its baseline.*wanted "false"/,
  )

  assert.throws(
    () =>
      assertRepositoryPolicy(
        makeRepository({
          properties: { 'temporarily-doesnt-touch-customers': 'false' },
          visibility: 'private',
        }),
      ),
    /Temporary customer exemption is outside its baseline.*wanted "true"/,
  )

  assert.equal(
    assertRepositoryPolicy(
      makeRepository({
        properties: { 'doesnt-touch-customers': 'false' },
        visibility: 'public',
      }),
    ),
    true,
  )
  assert.equal(
    assertRepositoryPolicy(
      makeRepository({
        properties: { 'doesnt-touch-customers': 'true' },
        visibility: 'public',
      }),
    ),
    false,
  )
  assert.equal(
    assertRepositoryPolicy(
      makeRepository({
        properties: { 'doesnt-touch-customers': 'false' },
        visibility: 'internal',
      }),
    ),
    false,
  )
})

test('runAdminPushTransaction completes full exemption push, restores protections, and persists CI receipt', async t => {
  const h = setupHarness(t, {
    repository: makeRepository({
      properties: {
        'disable-github-actions-security': 'false',
        'doesnt-touch-customers': 'false',
        'temporarily-doesnt-touch-customers': 'false',
      },
      visibility: 'public',
    }),
  })

  const outcome = await runAdminPushTransaction(makeInput(h.repoRoot), h.ports)

  assert.deepEqual(outcome, {
    branch: 'main',
    commitDelivered: 'delivered',
    protectionsRestored: true,
    recoveredPreviousOperation: false,
    sourceSha: SOURCE_SHA,
  })
  assert.equal(h.lockReleased(), true)
  assert.equal(h.patchedHistory.length, 2)
  assert.deepEqual(h.patchedHistory[0], {
    'temporarily-doesnt-touch-customers': 'true',
    'disable-github-actions-security': 'true',
  })
  assert.deepEqual(h.patchedHistory[1], {
    'temporarily-doesnt-touch-customers': 'false',
    'disable-github-actions-security': 'false',
  })
  assert.equal(h.savedRecords[0]?.phase, 'enabling-review-exemption')
  assert.equal(h.savedRecords[1]?.phase, 'pushing')
  assert.equal(h.savedRecords[1]?.pushStarted, true)
  assert.equal(h.deletedKeys.length, 1)

  const rows = openVowenState()
    .prepare('SELECT sha, branch, delivery FROM pending_push_green_queue')
    .all() as Array<{ branch: string; delivery: string; sha: string }>
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.sha, SOURCE_SHA)
  assert.equal(rows[0]?.branch, 'main')
})

test('runAdminPushTransaction handles audit-only exemption, skipped exemptions, and enterpriseOverrides', async t => {
  // Audit-only exemption -> initial phase is enabling-audit-exemption
  const h1 = setupHarness(t, {
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'false' },
      visibility: 'private',
    }),
  })
  const o1 = await runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports)
  assert.equal(o1.commitDelivered, 'delivered')
  assert.equal(h1.savedRecords[0]?.phase, 'enabling-audit-exemption')

  // Without exemption approval -> changedProperties = [], initial phase = pushing, no patchProperties calls
  const h2 = setupHarness(t, {
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'false' },
    }),
  })
  const o2 = await runAdminPushTransaction(
    makeInput(h2.repoRoot, { customPropertyExemptionApproval: undefined }),
    h2.ports,
  )
  assert.equal(o2.commitDelivered, 'delivered')
  assert.equal(h2.savedRecords[0]?.phase, 'pushing')
  assert.equal(h2.patchedHistory.length, 0)

  // enterpriseExemptions disabling both review and audit -> changedProperties = []
  const h3 = setupHarness(t, {
    repository: makeRepository({
      enterpriseExemptions: { audit: false, review: false },
      properties: {
        'disable-github-actions-security': 'false',
        'doesnt-touch-customers': 'false',
        'temporarily-doesnt-touch-customers': 'false',
      },
      visibility: 'public',
    }),
  })
  const o3 = await runAdminPushTransaction(makeInput(h3.repoRoot), h3.ports)
  assert.equal(o3.commitDelivered, 'delivered')
  assert.equal(h3.savedRecords[0]?.changedProperties.length, 0)
  assert.equal(h3.patchedHistory.length, 0)
})

test('runAdminPushTransaction validates expectedSource, expectedRemoteSha, and expectedRepository', async t => {
  const h = setupHarness(t)

  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, { expectedRemoteSha: REMOTE_SHA }),
        h.ports,
      ),
    /--force-with-lease requires --expected-source/,
  )
  assert.equal(h.lockReleased(), true)

  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, {
          expectedRemoteSha: 'bad-sha',
          expectedSource: SOURCE_SHA,
        }),
        h.ports,
      ),
    /Invalid expected remote commit/,
  )

  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, { expectedSource: 'not-a-sha' }),
        h.ports,
      ),
    /Invalid expected source commit/,
  )

  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, { expectedSource: 'a'.repeat(40) }),
        h.ports,
      ),
    /The checkout commit changed before the admin push/,
  )

  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, {
          expectedRepository: {
            branch: 'other-branch',
            host: 'github.com',
            owner: 'acme',
            repo: 'widget',
          },
        }),
        h.ports,
      ),
    /Admin push destination changed/,
  )

  // Remote SHA changed before push
  await assert.rejects(
    () =>
      runAdminPushTransaction(
        makeInput(h.repoRoot, {
          expectedRemoteSha: 'f'.repeat(40),
          expectedSource: SOURCE_SHA.toUpperCase(),
        }),
        h.ports,
      ),
    /The remote branch changed before the admin push/,
  )

  // Matching uppercase expectedSource, expectedRemoteSha, and expectedRepository enables forceWithLease
  const o = await runAdminPushTransaction(
    makeInput(h.repoRoot, {
      expectedRemoteSha: REMOTE_SHA.toUpperCase(),
      expectedRepository: {
        branch: 'main',
        host: 'GITHUB.COM',
        owner: 'ACME',
        repo: 'WIDGET',
      },
      expectedSource: SOURCE_SHA.toUpperCase(),
    }),
    h.ports,
  )
  assert.equal(o.commitDelivered, 'delivered')
  assert.equal(h.pushCalls[0]?.forceWithLease, true)
  assert.equal(h.pushCalls[0]?.expectedRemoteSha, REMOTE_SHA)
})

test('runAdminPushTransaction short-circuits when sourceSha already equals expectedRemoteSha and handles empty remote', async t => {
  const h1 = setupHarness(t, { remoteSha: SOURCE_SHA })
  const o1 = await runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports)
  assert.deepEqual(o1, {
    branch: 'main',
    commitDelivered: 'delivered',
    protectionsRestored: true,
    recoveredPreviousOperation: false,
    sourceSha: SOURCE_SHA,
  })
  assert.equal(h1.pushCalls.length, 0)

  // Empty remote (undefined -> EMPTY_REMOTE_SHA)
  const h2 = setupHarness(t, { remoteSha: undefined })
  const o2 = await runAdminPushTransaction(makeInput(h2.repoRoot), h2.ports)
  assert.equal(o2.commitDelivered, 'delivered')
  assert.equal(h2.pushCalls[0]?.expectedRemoteSha, EMPTY_SHA)
})

test('runAdminPushTransaction propagates preparation errors from repository mismatch and settled checks', async t => {
  const h1 = setupHarness(t, {
    repository: makeRepository({ owner: 'wrong-owner' }),
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports),
    /GitHub repository response does not match origin's push destination/,
  )

  const h2 = setupHarness(t)
  h2.ports.verifyPullRequestProtection = async () => {
    throw new Error('pr protection failed')
  }
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h2.repoRoot), h2.ports),
    /pr protection failed/,
  )

  const h3 = setupHarness(t)
  h3.ports.readPreparationRemoteSha = async () => {
    throw new Error('remote check failed')
  }
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h3.repoRoot), h3.ports),
    /remote check failed/,
  )
})

test('runAdminPushTransaction handles beginPushAttempt and pushCommit failures and recovery outcomes', async t => {
  // 1. patchProperties throws -> not-delivered with cause error
  const h1 = setupHarness(t)
  h1.ports.patchProperties = () => {
    throw new Error('patch failed')
  }
  const o1 = await runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports)
  assert.equal(o1.commitDelivered, 'not-delivered')
  assert.equal(o1.protectionsRestored, true)
  assert.equal(o1.error, 'patch failed')

  // 2. patchProperties does not confirm readback -> not-delivered
  const h2 = setupHarness(t)
  h2.ports.patchProperties = () => {
    // Do not update repository properties so readback fails confirmation
  }
  const o2 = await runAdminPushTransaction(makeInput(h2.repoRoot), h2.ports)
  assert.equal(o2.commitDelivered, 'not-delivered')
  assert.match(o2.error ?? '', /did not confirm the admin delivery exemptions/)

  // 3. saveRecovery throws after pushStarted=true -> initialOutcome='unknown' -> resolved via readRemoteSha
  const h3 = setupHarness(t)
  let saveCount3 = 0
  const origSave3 = h3.ports.saveRecovery
  h3.ports.saveRecovery = record => {
    saveCount3 += 1
    if (saveCount3 === 2) {
      throw new Error('disk full')
    }
    origSave3(record)
  }
  const o3 = await runAdminPushTransaction(makeInput(h3.repoRoot), h3.ports)
  assert.equal(o3.commitDelivered, 'not-delivered')
  assert.equal(o3.protectionsRestored, true)
  assert.equal(o3.error, 'disk full')

  // 4. ports.push throws, remote stayed at expectedRemoteSha -> not-delivered
  const h4 = setupHarness(t)
  h4.ports.push = () => {
    throw 'network timeout'
  }
  const o4 = await runAdminPushTransaction(makeInput(h4.repoRoot), h4.ports)
  assert.equal(o4.commitDelivered, 'not-delivered')
  assert.equal(o4.error, 'network timeout')

  // 5. ports.push returns non-zero with empty stderr, remote was updated to sourceSha -> delivered!
  const h5 = setupHarness(t)
  h5.ports.push = () => {
    h5.setRemoteSha(SOURCE_SHA)
    return { code: 2, stderr: '   ', stdout: '' }
  }
  const o5 = await runAdminPushTransaction(makeInput(h5.repoRoot), h5.ports)
  assert.equal(o5.commitDelivered, 'delivered')
  assert.equal(o5.protectionsRestored, true)
  assert.equal(o5.error, undefined)

  // 6. ports.push returns non-zero with stderr, remote is empty and expected empty -> not-delivered
  const h6 = setupHarness(t, { remoteSha: undefined })
  h6.ports.push = () => ({ code: 128, stderr: 'rejected by hook', stdout: '' })
  const o6 = await runAdminPushTransaction(makeInput(h6.repoRoot), h6.ports)
  assert.equal(o6.commitDelivered, 'not-delivered')
  assert.equal(o6.error, 'rejected by hook')

  // 7. ports.push fails with empty stderr and remote moved to unexpected SHA -> delivery-unknown
  const h7 = setupHarness(t)
  h7.ports.push = () => {
    h7.setRemoteSha('9'.repeat(40))
    return { code: 3, stderr: '', stdout: '' }
  }
  const o7 = await runAdminPushTransaction(makeInput(h7.repoRoot), h7.ports)
  assert.equal(o7.commitDelivered, 'unknown')
  assert.equal(o7.protectionsRestored, true)
  assert.match(o7.error ?? '', /Push delivery remains unknown/)
  assert.equal(h7.savedRecords.at(-1)?.phase, 'delivery-unknown')

  // 8. readRemoteSha throws after failed push -> delivery-unknown
  const h8 = setupHarness(t)
  h8.ports.push = () => ({ code: 1, stderr: 'ssh failed', stdout: '' })
  h8.ports.readRemoteSha = () => {
    throw new Error('ls-remote error')
  }
  const o8 = await runAdminPushTransaction(makeInput(h8.repoRoot), h8.ports)
  assert.equal(o8.commitDelivered, 'unknown')
  assert.match(
    o8.error ?? '',
    /remote delivery could not be inspected: ls-remote error/,
  )

  // 9. restoreAdminProtections throws in restoreAfterFailure -> protectionsRestored: false
  const h9 = setupHarness(t)
  let patchCount9 = 0
  const origPatch9 = h9.ports.patchProperties
  h9.ports.patchProperties = props => {
    patchCount9 += 1
    if (patchCount9 === 2) {
      throw new Error('restore denied')
    }
    origPatch9(props)
  }
  const o9 = await runAdminPushTransaction(makeInput(h9.repoRoot), h9.ports)
  assert.equal(o9.commitDelivered, 'delivered')
  assert.equal(o9.protectionsRestored, false)
  assert.match(
    o9.error ?? '',
    /Protection restoration is pending: restore denied/,
  )

  // 10. persistAdminPushCiReceipt throws after delivered push -> saves delivery-unknown
  const h10 = setupHarness(t)
  h10.ports.push = config => {
    closeVowenState()
    const blockingFile = path.join(h10.tempDir, 'blocking-state')
    writeFileSync(blockingFile, 'not-a-dir')
    setPath('socket-state-dir', blockingFile)
    h10.setRemoteSha(config.sourceSha)
    return { code: 0, stderr: '', stdout: '' }
  }
  const o10 = await runAdminPushTransaction(makeInput(h10.repoRoot), h10.ports)
  assert.equal(o10.commitDelivered, 'delivered')
  assert.equal(o10.protectionsRestored, true)
  assert.match(o10.error ?? '', /pending CI receipt could not be persisted/)
  assert.equal(h10.savedRecords.at(-1)?.phase, 'delivery-unknown')
})

test('runAdminPushTransaction recovers prior push records (delivered, not-delivered, legacy, errors)', async t => {
  // 1. Prior push with pushStarted=false -> not-delivered, then runs new push
  const h1 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord({
      changedProperties: ['disable-github-actions-security'],
      originalProperties: { 'disable-github-actions-security': 'false' },
      pushStarted: false,
    }),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  const o1 = await runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports)
  assert.equal(o1.recoveredPreviousOperation, true)
  assert.equal(o1.commitDelivered, 'delivered')
  assert.deepEqual(h1.patchedHistory[0], {
    'disable-github-actions-security': 'false',
  })

  // 2. Prior legacy push already delivered (remoteSha === sourceSha) & new head already at remote
  const legacy: LegacyAdminPushRecoveryRecord = {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: [],
    expectedRemoteSha: REMOTE_SHA,
    host: 'github.com',
    operationId: 'legacy-1',
    originalProperties: {},
    owner: 'acme',
    phase: 'pushing',
    pushStarted: true,
    repo: 'widget',
    sourceSha: SOURCE_SHA,
    visibility: 'private',
  }
  const h2 = setupHarness(t, {
    initialRecovery: legacy,
    remoteSha: SOURCE_SHA,
  })
  const o2 = await runAdminPushTransaction(makeInput(h2.repoRoot), h2.ports)
  assert.equal(o2.recoveredPreviousOperation, true)
  assert.equal(o2.commitDelivered, 'delivered')

  // 3. Prior push with pushStarted=true, remoteSha matches expectedRemoteSha -> not-delivered
  const h3 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord({
      expectedRemoteSha: EMPTY_SHA,
      pushStarted: true,
    }),
    remoteSha: undefined,
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  const o3 = await runAdminPushTransaction(makeInput(h3.repoRoot), h3.ports)
  assert.equal(o3.recoveredPreviousOperation, true)

  // 4. Prior push recovery: readRemoteSha throws -> saves delivery-unknown and throws
  const h4 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord({ pushStarted: true }),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  h4.ports.readRemoteSha = () => {
    throw new Error('remote unreachable')
  }
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h4.repoRoot), h4.ports),
    /delivery check failed.*remote unreachable/,
  )
  assert.equal(h4.savedRecords.at(-1)?.phase, 'delivery-unknown')

  // 5. Prior push recovery: remote matches neither -> saves delivery-unknown and throws
  const h5 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord({ pushStarted: true }),
    remoteSha: '9'.repeat(40),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h5.repoRoot), h5.ports),
    /delivery is unresolved/,
  )
  assert.equal(h5.savedRecords.at(-1)?.phase, 'delivery-unknown')

  // 6. Prior push recovery: delivered, but persistAdminPushCiReceipt fails -> throws
  const h6 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord({ pushStarted: true }),
    remoteSha: SOURCE_SHA,
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  closeVowenState()
  const blockingFile = path.join(h6.tempDir, 'blocking-state-prior')
  writeFileSync(blockingFile, 'not-a-dir')
  setPath('socket-state-dir', blockingFile)
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h6.repoRoot), h6.ports),
    /pending CI receipt could not be persisted/,
  )
  assert.equal(h6.savedRecords.at(-1)?.phase, 'delivery-unknown')

  // 7. Prior push recovery: repository mismatch -> throws
  const h7 = setupHarness(t, {
    initialRecovery: makePushRecoveryRecord(),
    repository: makeRepository({ repo: 'different' }),
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h7.repoRoot), h7.ports),
    /GitHub repository response does not match origin's push destination/,
  )
})

test('runAdminPushTransaction rejects invalid push recovery records across validation checks', async t => {
  const invalidCases: Array<{
    name: string
    record: AdminPushRecoveryRecord
  }> = [
    {
      name: 'host mismatch',
      record: makePushRecoveryRecord({ host: 'other.example.com' }),
    },
    {
      name: 'invalid sourceSha',
      record: makePushRecoveryRecord({ sourceSha: 'bad-sha' }),
    },
    {
      name: 'invalid expectedRemoteSha',
      record: makePushRecoveryRecord({ expectedRemoteSha: 'bad-sha' }),
    },
    {
      name: 'duplicate changedProperties',
      record: makePushRecoveryRecord({
        changedProperties: [
          'disable-github-actions-security',
          'disable-github-actions-security',
        ],
      }),
    },
    {
      name: 'unsupported changedProperties entry',
      record: makePushRecoveryRecord({
        changedProperties: ['unknown-prop'],
        originalProperties: { 'unknown-prop': 'false' },
      }),
    },
    {
      name: 'extra key in originalProperties',
      record: makePushRecoveryRecord({
        changedProperties: [],
        auditFallbackUsed: false,
        originalProperties: { 'disable-github-actions-security': 'false' },
      }),
    },
    {
      name: 'non-string/non-null originalProperties value',
      record: makePushRecoveryRecord({
        originalProperties: {
          'disable-github-actions-security': 123 as unknown as string,
        },
      }),
    },
    {
      name: 'empty branch',
      record: makePushRecoveryRecord({ branch: '' }),
    },
    {
      name: 'auditFallbackUsed mismatch',
      record: makePushRecoveryRecord({
        auditFallbackUsed: false,
        changedProperties: ['disable-github-actions-security'],
      }),
    },
    {
      name: 'invalid visibility',
      record: makePushRecoveryRecord({
        visibility: 'secret' as 'private',
      }),
    },
  ]

  for (const item of invalidCases) {
    const h = setupHarness(t)
    const key = adminPushRecoveryKey(makeDestination())
    h.ports.readRecovery = k => (k === key ? item.record : undefined)
    await assert.rejects(
      () => runAdminPushTransaction(makeInput(h.repoRoot), h.ports),
      /Admin push recovery record is invalid/,
      item.name,
    )
  }
})

test('runAdminPushTransaction recovers prior merge records', async t => {
  // 1. Merge recovery repository mismatch
  const h1 = setupHarness(t, {
    initialRecovery: makeMergeRecoveryRecord(),
    repository: makeRepository({ repo: 'other' }),
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h1.repoRoot), h1.ports),
    /GitHub repository response does not match origin's push destination/,
  )

  // 2. Merge recovery without resolveMergeDelivery port -> delivery unknown
  const h2 = setupHarness(t, {
    initialRecovery: makeMergeRecoveryRecord(),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h2.repoRoot), h2.ports),
    /Previous admin merge delivery remains unknown/,
  )

  // 3. Merge recovery delivered without persistMergeFollowup -> throws guidance
  const h3 = setupHarness(t, {
    initialRecovery: makeMergeRecoveryRecord(),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  h3.ports.resolveMergeDelivery = () => ({
    mergeSha: MERGE_SHA,
    outcome: 'delivered',
  })
  await assert.rejects(
    () => runAdminPushTransaction(makeInput(h3.repoRoot), h3.ports),
    /this command cannot persist post-merge CI/,
  )

  // 4. Merge recovery delivered with persistMergeFollowup -> succeeds and proceeds with push
  const h4 = setupHarness(t, {
    initialRecovery: makeMergeRecoveryRecord(),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  const followups: string[] = []
  h4.ports.resolveMergeDelivery = () => ({
    mergeSha: MERGE_SHA,
    outcome: 'delivered',
  })
  h4.ports.persistMergeFollowup = (_record, mergeSha) => {
    followups.push(mergeSha)
  }
  const o4 = await runAdminPushTransaction(makeInput(h4.repoRoot), h4.ports)
  assert.equal(o4.recoveredPreviousOperation, true)
  assert.equal(o4.commitDelivered, 'delivered')
  assert.deepEqual(followups, [MERGE_SHA])

  // 5. Merge recovery not-delivered -> succeeds and proceeds with push
  const h5 = setupHarness(t, {
    initialRecovery: makeMergeRecoveryRecord({ operationStarted: false }),
    repository: makeRepository({
      properties: { 'disable-github-actions-security': 'true' },
    }),
  })
  h5.ports.resolveMergeDelivery = () => ({ outcome: 'not-delivered' })
  const o5 = await runAdminPushTransaction(makeInput(h5.repoRoot), h5.ports)
  assert.equal(o5.recoveredPreviousOperation, true)
  assert.equal(o5.commitDelivered, 'delivered')
})
