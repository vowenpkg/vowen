import assert from 'node:assert/strict'
import test from 'node:test'

import type { AdminPushRepository } from '../../../../../../../.vowen/scripts/github/admin/push/github.mts'
import {
  recoverAdminProtectionRecord,
  restoreAdminProtections,
  type AdminProtectionMutationPorts,
  type AdminProtectionRecoveryPorts,
} from '../../../../../../../.vowen/scripts/github/admin/push/transaction/protection.mts'
import type {
  AdminMergeRecoveryRecord,
  AdminPushRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
  LegacyAdminPushRecoveryRecord,
} from '../../../../../../../.vowen/scripts/state/db.mts'

const AUDIT_PROP = 'disable-github-actions-security'
const TEMP_PROP = 'temporarily-doesnt-touch-customers'

function makeRepo(
  properties: Record<string, string | null> = {},
): AdminPushRepository {
  return {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'acme',
    properties,
    repo: 'widget',
    visibility: 'public',
  }
}

function makePushRecord(
  overrides: Partial<ExplicitAdminPushRecoveryRecord> = {},
): ExplicitAdminPushRecoveryRecord {
  return {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: [TEMP_PROP],
    expectedRemoteSha: '1'.repeat(40),
    host: 'github.com',
    kind: 'push',
    operationId: 'op-1',
    originalProperties: { [TEMP_PROP]: 'false' },
    owner: 'acme',
    phase: 'restoration-pending',
    pushStarted: true,
    repo: 'widget',
    sourceSha: '2'.repeat(40),
    version: 1,
    visibility: 'public',
    ...overrides,
  }
}

function makeLegacyRecord(
  overrides: Partial<LegacyAdminPushRecoveryRecord> = {},
): LegacyAdminPushRecoveryRecord {
  return {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: [TEMP_PROP],
    expectedRemoteSha: '1'.repeat(40),
    host: 'github.com',
    operationId: 'op-legacy',
    originalProperties: { [TEMP_PROP]: 'false' },
    owner: 'acme',
    phase: 'restoration-pending',
    pushStarted: true,
    repo: 'widget',
    sourceSha: '2'.repeat(40),
    visibility: 'public',
    ...overrides,
  }
}

function makeMergeRecord(
  overrides: Partial<AdminMergeRecoveryRecord> = {},
): AdminMergeRecoveryRecord {
  return {
    baseBranch: 'main',
    baseRepo: 'acme/widget',
    baseSha: '1'.repeat(40),
    changedProperties: [TEMP_PROP],
    expectedHeadSha: '2'.repeat(40),
    host: 'github.com',
    kind: 'merge',
    operationId: 'op-merge',
    operationStarted: true,
    originalProperties: { [TEMP_PROP]: 'false' },
    owner: 'acme',
    phase: 'restoration-pending',
    pr: 42,
    repo: 'widget',
    version: 1,
    visibility: 'public',
    ...overrides,
  }
}

function makeMutationPorts(
  overrides: Partial<AdminProtectionMutationPorts> = {},
): {
  ports: AdminProtectionMutationPorts
  patched: Array<Readonly<Record<string, string | null>>>
  saved: AdminPushRecoveryRecord[]
} {
  const patched: Array<Readonly<Record<string, string | null>>> = []
  const saved: AdminPushRecoveryRecord[] = []
  const ports: AdminProtectionMutationPorts = {
    patchProperties(properties) {
      patched.push(properties)
    },
    readRepository() {
      return makeRepo({ [TEMP_PROP]: 'false' })
    },
    saveRecovery(record) {
      saved.push(record)
    },
    ...overrides,
  }
  return { ports, patched, saved }
}

function makeRecoveryPorts(
  overrides: Partial<AdminProtectionRecoveryPorts> = {},
): {
  ports: AdminProtectionRecoveryPorts
  deleted: string[]
  followups: Array<{ record: AdminMergeRecoveryRecord; mergeSha: string }>
  patched: Array<Readonly<Record<string, string | null>>>
  saved: AdminPushRecoveryRecord[]
} {
  const deleted: string[] = []
  const followups: Array<{
    record: AdminMergeRecoveryRecord
    mergeSha: string
  }> = []
  const { ports: mutationPorts, patched, saved } = makeMutationPorts(overrides)
  const ports: AdminProtectionRecoveryPorts = {
    ...mutationPorts,
    deleteRecovery(key) {
      deleted.push(key)
    },
    persistMergeFollowup(record, mergeSha) {
      followups.push({ record, mergeSha })
    },
    resolveMergeDelivery() {
      return { outcome: 'not-delivered' }
    },
    resolvePushDelivery() {
      return 'not-delivered'
    },
    ...overrides,
  }
  return { ports, deleted, followups, patched, saved }
}

test('restoreAdminProtections returns early when changedProperties is empty', () => {
  const repository = makeRepo({ [TEMP_PROP]: 'false' })
  const { ports, patched, saved } = makeMutationPorts()

  const result = restoreAdminProtections({
    ports,
    record: makePushRecord({ changedProperties: [], originalProperties: {} }),
    repository,
  })

  assert.equal(result, repository)
  assert.equal(patched.length, 0)
  assert.equal(saved.length, 0)
})

test('restoreAdminProtections skips patch when values already match originalProperties', () => {
  const repository = makeRepo({ [TEMP_PROP]: 'false' })
  const { ports, patched, saved } = makeMutationPorts()

  const result = restoreAdminProtections({
    ports,
    record: makePushRecord(),
    repository,
  })

  assert.equal(result, repository)
  assert.equal(patched.length, 0)
  assert.equal(saved.length, 0)
})

test('restoreAdminProtections saves restoration-pending and throws on pre-patch conflicts', () => {
  const repository = makeRepo({ [TEMP_PROP]: 'other', [AUDIT_PROP]: 'false' })
  const { ports, patched, saved } = makeMutationPorts()

  assert.throws(
    () =>
      restoreAdminProtections({
        ports,
        record: makePushRecord({
          changedProperties: [TEMP_PROP, AUDIT_PROP],
          originalProperties: { [TEMP_PROP]: null, [AUDIT_PROP]: 'false' },
        }),
        repository,
      }),
    /Protection restoration found changed values for temporarily-doesnt-touch-customers/,
  )

  assert.equal(patched.length, 0)
  assert.equal(saved.length, 1)
  assert.equal(saved[0]?.phase, 'restoration-pending')
})

test('restoreAdminProtections patches changed properties and returns read-back repository', () => {
  const initialRepo = makeRepo({ [TEMP_PROP]: 'true', [AUDIT_PROP]: 'true' })
  const updatedRepo = makeRepo({ [TEMP_PROP]: null, [AUDIT_PROP]: 'false' })
  const { ports, patched, saved } = makeMutationPorts({
    readRepository: () => updatedRepo,
  })

  const result = restoreAdminProtections({
    ports,
    record: makePushRecord({
      changedProperties: [TEMP_PROP, AUDIT_PROP],
      originalProperties: { [TEMP_PROP]: null, [AUDIT_PROP]: 'false' },
    }),
    repository: initialRepo,
  })

  assert.equal(result, updatedRepo)
  assert.deepEqual(patched, [{ [TEMP_PROP]: null, [AUDIT_PROP]: 'false' }])
  assert.equal(saved.length, 1)
  assert.equal(saved[0]?.phase, 'restoring')
})

test('restoreAdminProtections proceeds when saving restoring phase throws if patch and read-back succeed', () => {
  const initialRepo = makeRepo({ [TEMP_PROP]: 'true' })
  const updatedRepo = makeRepo({ [TEMP_PROP]: 'false' })
  const { ports, patched } = makeMutationPorts({
    readRepository: () => updatedRepo,
    saveRecovery: () => {
      throw new Error('journal busy')
    },
  })

  const result = restoreAdminProtections({
    ports,
    record: makePushRecord(),
    repository: initialRepo,
  })

  assert.equal(result, updatedRepo)
  assert.deepEqual(patched, [{ [TEMP_PROP]: 'false' }])
})

test('restoreAdminProtections handles patch errors across journal success/failure combinations', () => {
  const initialRepo = makeRepo({ [TEMP_PROP]: 'true' })

  // 1. patch fails, restoring save succeeded, pending save succeeds -> rethrows original error
  const saved1: AdminPushRecoveryRecord[] = []
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: makeMutationPorts({
          patchProperties: () => {
            throw new Error('patch failed')
          },
          saveRecovery: record => {
            saved1.push(record)
          },
        }).ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /^Error: patch failed$/u,
  )
  assert.deepEqual(
    saved1.map(item => item.phase),
    ['restoring', 'restoration-pending'],
  )

  // 2. patch fails, restoring save failed, pending save succeeds
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: makeMutationPorts({
          patchProperties: () => {
            throw new Error('patch failed')
          },
          saveRecovery: record => {
            if (record.phase === 'restoring') {
              throw new Error('restoring journal down')
            }
          },
        }).ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /Protection restore failed \(patch failed\); restoring phase update failed \(restoring journal down\)\./,
  )

  // 3. patch fails, restoring save succeeded, pending save failed
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: makeMutationPorts({
          patchProperties: () => {
            throw new Error('patch failed')
          },
          saveRecovery: record => {
            if (record.phase === 'restoration-pending') {
              throw new Error('pending journal down')
            }
          },
        }).ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /Protection restore failed \(patch failed\); recovery state update failed \(pending journal down\)\./,
  )

  // 4. patch fails, both restoring save and pending save fail
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: makeMutationPorts({
          patchProperties: () => {
            throw new Error('patch failed')
          },
          saveRecovery: () => {
            throw new Error('journal completely down')
          },
        }).ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /Protection restore failed \(patch failed\); recovery state update failed \(journal completely down\); restoring phase update also failed \(journal completely down\)\./,
  )
})

test('restoreAdminProtections throws conflict or read-back mismatch when read-back differs', () => {
  const initialRepo = makeRepo({ [TEMP_PROP]: 'true' })

  // Read-back yields a conflicting value ('other')
  const conflictPorts = makeMutationPorts({
    readRepository: () => makeRepo({ [TEMP_PROP]: 'other' }),
  })
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: conflictPorts.ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /Protection restoration found changed values for temporarily-doesnt-touch-customers/,
  )
  assert.equal(conflictPorts.saved.at(-1)?.phase, 'restoration-pending')

  // Read-back still yields 'true' (no conflict, but didn't apply)
  const stalePorts = makeMutationPorts({
    readRepository: () => makeRepo({ [TEMP_PROP]: 'true' }),
  })
  assert.throws(
    () =>
      restoreAdminProtections({
        ports: stalePorts.ports,
        record: makePushRecord(),
        repository: initialRepo,
      }),
    /Protection restoration did not read back the saved values\. The recovery record remains pending\./,
  )
  assert.equal(stalePorts.saved.at(-1)?.phase, 'restoration-pending')
})

test('recoverAdminProtectionRecord handles push records across unknown and resolved deliveries', () => {
  const repo = makeRepo({ [TEMP_PROP]: 'false' })

  const unknownPorts = makeRecoveryPorts({
    resolvePushDelivery: () => 'unknown',
  })
  const unknownOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: unknownPorts.ports,
    record: makePushRecord(),
    repository: repo,
  })
  assert.deepEqual(unknownOutcome, { delivery: 'unknown', repository: repo })
  assert.equal(unknownPorts.saved.length, 1)
  assert.equal(unknownPorts.saved[0]?.phase, 'delivery-unknown')
  assert.equal(unknownPorts.deleted.length, 0)

  const deliveredPorts = makeRecoveryPorts({
    resolvePushDelivery: () => 'delivered',
  })
  const deliveredOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: deliveredPorts.ports,
    record: makeLegacyRecord(),
    repository: repo,
  })
  assert.deepEqual(deliveredOutcome, {
    delivery: 'delivered',
    repository: repo,
  })
  assert.deepEqual(deliveredPorts.deleted, ['github.com/acme/widget'])
  assert.equal(deliveredPorts.saved.length, 0)
})

test('recoverAdminProtectionRecord handles merge records for not-started, unknown, delivered, and not-delivered', () => {
  const repo = makeRepo({ [TEMP_PROP]: 'false' })

  // operationStarted: false does not call resolveMergeDelivery
  let resolveMergeCalled = false
  const notStartedPorts = makeRecoveryPorts({
    resolveMergeDelivery: () => {
      resolveMergeCalled = true
      return { outcome: 'unknown' }
    },
  })
  const notStartedOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: notStartedPorts.ports,
    record: makeMergeRecord({ operationStarted: false }),
    repository: repo,
  })
  assert.equal(resolveMergeCalled, false)
  assert.deepEqual(notStartedOutcome, {
    delivery: 'not-delivered',
    repository: repo,
  })
  assert.deepEqual(notStartedPorts.deleted, ['github.com/acme/widget'])

  // outcome: unknown
  const unknownPorts = makeRecoveryPorts({
    resolveMergeDelivery: () => ({ outcome: 'unknown' }),
  })
  const unknownOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: unknownPorts.ports,
    record: makeMergeRecord({ operationStarted: true }),
    repository: repo,
  })
  assert.deepEqual(unknownOutcome, { delivery: 'unknown', repository: repo })
  assert.equal(unknownPorts.saved[0]?.phase, 'delivery-unknown')
  assert.equal(unknownPorts.deleted.length, 0)

  // outcome: delivered
  const deliveredPorts = makeRecoveryPorts({
    resolveMergeDelivery: () => ({
      outcome: 'delivered',
      mergeSha: '3'.repeat(40),
    }),
  })
  const deliveredOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: deliveredPorts.ports,
    record: makeMergeRecord({ operationStarted: true }),
    repository: repo,
  })
  assert.deepEqual(deliveredOutcome, {
    delivery: 'delivered',
    mergeSha: '3'.repeat(40),
    repository: repo,
  })
  assert.equal(deliveredPorts.saved[0]?.phase, 'delivery-unknown')
  assert.equal(
    (deliveredPorts.saved[0] as AdminMergeRecoveryRecord).confirmedMergeSha,
    '3'.repeat(40),
  )
  assert.equal(deliveredPorts.followups.length, 1)
  assert.equal(deliveredPorts.followups[0]?.mergeSha, '3'.repeat(40))
  assert.deepEqual(deliveredPorts.deleted, ['github.com/acme/widget'])

  // outcome: not-delivered when operationStarted is true
  const notDeliveredPorts = makeRecoveryPorts({
    resolveMergeDelivery: () => ({ outcome: 'not-delivered' }),
  })
  const notDeliveredOutcome = recoverAdminProtectionRecord({
    key: 'github.com/acme/widget',
    ports: notDeliveredPorts.ports,
    record: makeMergeRecord({ operationStarted: true }),
    repository: repo,
  })
  assert.deepEqual(notDeliveredOutcome, {
    delivery: 'not-delivered',
    repository: repo,
  })
  assert.deepEqual(notDeliveredPorts.deleted, ['github.com/acme/widget'])
})
