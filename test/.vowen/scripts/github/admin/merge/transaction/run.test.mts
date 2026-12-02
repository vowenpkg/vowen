import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  AdminMergeRecoveryRecord,
  AdminPushRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
} from '../../../../../../../.vowen/scripts/state/db.mts'
import type { AdminPushDestination } from '../../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminPushRepository } from '../../../../../../../.vowen/scripts/github/admin/push/github.mts'
import type {
  MergeReceiptClassification,
  PullRequestState,
} from '../../../../../../../.vowen/scripts/github/admin/merge/model.mts'

const SHA_HEAD = '1'.repeat(40)
const SHA_BASE = '2'.repeat(40)
const SHA_OTHER_BASE = '3'.repeat(40)
const SHA_MERGE = '4'.repeat(40)

interface MockState {
  captureFollowupRoot: (
    repoRoot: string,
    destination: AdminPushDestination,
  ) => string
  deleteRecovery: (key: string) => void
  mergePullRequest: (
    destination: AdminPushDestination,
    pr: number,
    expectedSource: string,
  ) => void
  patchProperties: (
    destination: AdminPushDestination,
    properties: Readonly<Record<string, string | null>>,
  ) => void
  readPullRequest: (
    destination: AdminPushDestination,
    pr: number,
  ) => PullRequestState
  readRecovery: (key: string) => AdminPushRecoveryRecord | undefined
  readRemoteSha: (
    destination: AdminPushDestination,
    branch: string,
    repoRoot: string,
  ) => string | undefined
  readRepository: (destination: AdminPushDestination) => AdminPushRepository
  recordFollowup: (
    record: AdminMergeRecoveryRecord,
    mergeSha: string,
    options?: { readonly protectionsRestored?: boolean | undefined },
  ) => void
  resolveMergeDelivery: (
    destination: AdminPushDestination,
    record: AdminMergeRecoveryRecord,
  ) => MergeReceiptClassification
  writeRecovery: (record: AdminPushRecoveryRecord) => void
}

const MOCK_KEY = Symbol.for('vowen.test.adminMergeTransactionRunMocks')
const mockState = {} as MockState
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_SUFFIX = '/.vowen/scripts/github/admin/merge/transaction/run.mts'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:run-db') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeTransactionRunMocks')]
          export function adminPushRecoveryKey(config) {
            return \`\${config.host.toLowerCase()}/\${config.owner.toLowerCase()}/\${config.repo.toLowerCase()}\`
          }
          export function readAdminPushRecovery(key) {
            return state.readRecovery(key)
          }
          export function writeAdminPushRecovery(record) {
            return state.writeRecovery(record)
          }
          export function deleteAdminPushRecovery(key) {
            return state.deleteRecovery(key)
          }
        `,
      }
    }
    if (url === 'mock:run-push-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeTransactionRunMocks')]
          export function patchAdminPushProperties(destination, properties) {
            return state.patchProperties(destination, properties)
          }
          export function readAdminPushRepository(destination) {
            return state.readRepository(destination)
          }
        `,
      }
    }
    if (url === 'mock:run-push-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeTransactionRunMocks')]
          export function readAdminPushRemoteSha(destination, branch, repoRoot) {
            return state.readRemoteSha(destination, branch, repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:run-followup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeTransactionRunMocks')]
          export function captureAdminMergeFollowupRoot(repoRoot, destination) {
            return state.captureFollowupRoot(repoRoot, destination)
          }
          export function recordAdminMergeFollowup(record, mergeSha, options) {
            return state.recordFollowup(record, mergeSha, options)
          }
        `,
      }
    }
    if (url === 'mock:run-merge-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeTransactionRunMocks')]
          export function mergePullRequest(destination, pr, expectedSource) {
            return state.mergePullRequest(destination, pr, expectedSource)
          }
          export function readPullRequest(destination, pr) {
            return state.readPullRequest(destination, pr)
          }
          export function resolveAdminMergeDelivery(destination, record) {
            return state.resolveMergeDelivery(destination, record)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(TARGET_SUFFIX)) {
      if (specifier === '../../../../state/db.mts') {
        return { shortCircuit: true, url: 'mock:run-db' }
      }
      if (specifier === '../../push/github.mts') {
        return { shortCircuit: true, url: 'mock:run-push-github' }
      }
      if (specifier === '../../push/git.mts') {
        return { shortCircuit: true, url: 'mock:run-push-git' }
      }
      if (specifier === '../followup.mts') {
        return { shortCircuit: true, url: 'mock:run-followup' }
      }
      if (specifier === '../github.mts') {
        return { shortCircuit: true, url: 'mock:run-merge-github' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { recoverAdminProtectionForDestination, runAdminMergeTransaction } =
  await import('../../../../../../../.vowen/scripts/github/admin/merge/transaction/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeDestination(): AdminPushDestination {
  return {
    host: 'github.com',
    owner: 'acme',
    pushUrl: 'https://github.com/acme/widget.git',
    repo: 'widget',
  }
}

function makeRepository(
  properties: Record<string, string | null> = {
    'disable-github-actions-security': 'false',
    'temporarily-doesnt-touch-customers': 'false',
  },
): AdminPushRepository {
  return {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'acme',
    properties: { ...properties },
    repo: 'widget',
    visibility: 'public',
  }
}

function makePull(overrides: Partial<PullRequestState> = {}): PullRequestState {
  return {
    baseRef: 'main',
    baseRepo: 'acme/widget',
    baseSha: SHA_BASE,
    draft: false,
    headRef: 'feat/x',
    headSha: SHA_HEAD,
    mergeCommitSha: undefined,
    mergeable: true,
    merged: false,
    number: 42,
    state: 'open',
    ...overrides,
  }
}

interface Harness {
  deletedKeys: string[]
  followupCalls: Array<{
    mergeSha: string
    options: { readonly protectionsRestored?: boolean | undefined } | undefined
    record: AdminMergeRecoveryRecord
  }>
  mergeCalls: Array<{ expectedSource: string; pr: number }>
  patchedHistory: Array<Readonly<Record<string, string | null>>>
  properties: Record<string, string | null>
  savedRecords: AdminPushRecoveryRecord[]
  storedRecord: AdminPushRecoveryRecord | undefined
}

function setupHarness(
  initialProperties: Record<string, string | null> = {
    'disable-github-actions-security': 'false',
    'temporarily-doesnt-touch-customers': 'false',
  },
): Harness {
  const harness: Harness = {
    deletedKeys: [],
    followupCalls: [],
    mergeCalls: [],
    patchedHistory: [],
    properties: { ...initialProperties },
    savedRecords: [],
    storedRecord: undefined,
  }
  mockState.captureFollowupRoot = repoRoot => repoRoot
  mockState.readRecovery = () => harness.storedRecord
  mockState.writeRecovery = record => {
    harness.storedRecord = structuredClone(record)
    harness.savedRecords.push(structuredClone(record))
  }
  mockState.deleteRecovery = key => {
    harness.deletedKeys.push(key)
    harness.storedRecord = undefined
  }
  mockState.patchProperties = (_dest, patch) => {
    harness.patchedHistory.push({ ...patch })
    Object.assign(harness.properties, patch)
  }
  mockState.readRepository = () => makeRepository(harness.properties)
  mockState.readPullRequest = () => makePull()
  mockState.mergePullRequest = (_dest, pr, expectedSource) => {
    harness.mergeCalls.push({ expectedSource, pr })
  }
  mockState.resolveMergeDelivery = () => ({
    kind: 'delivered',
    mergeSha: SHA_MERGE,
  })
  mockState.recordFollowup = (record, mergeSha, options) => {
    harness.followupCalls.push({ mergeSha, options, record })
  }
  mockState.readRemoteSha = () => undefined
  return harness
}

test('runAdminMergeTransaction succeeds with review and audit exemptions and restores protections', () => {
  const harness = setupHarness()
  const outcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: true,
    preMergeRunId: 99,
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })

  assert.equal(outcome.mergeConfirmed, true)
  assert.equal(outcome.mergeCommitSha, SHA_MERGE)
  assert.equal(outcome.protectionsRestored, true)
  assert.equal(outcome.recoveryCleared, true)
  assert.equal(outcome.error, undefined)
  assert.deepEqual(outcome.postMergeCi, {
    error: undefined,
    persisted: true,
    status: 'pending',
  })
  assert.equal(outcome.pr, 42)
  assert.equal(outcome.preMergeRunId, 99)
  assert.equal(outcome.repository, 'acme/widget')
  assert.equal(harness.savedRecords[0]?.phase, 'enabling-review-exemption')
  assert.equal(harness.savedRecords[1]?.phase, 'merging')
  assert.equal(harness.savedRecords[2]?.phase, 'restoring')
  assert.deepEqual(harness.properties, {
    'disable-github-actions-security': 'false',
    'temporarily-doesnt-touch-customers': 'false',
  })
  assert.equal(harness.followupCalls.length, 1)
  assert.deepEqual(harness.followupCalls[0]?.options, {
    protectionsRestored: true,
  })
  assert.deepEqual(harness.deletedKeys, ['github.com/acme/widget'])
})

test('runAdminMergeTransaction supports audit-only exemptions and zero-exemption merges', () => {
  const auditOnly = setupHarness({
    'disable-github-actions-security': 'false',
    'temporarily-doesnt-touch-customers': 'true',
  })
  const auditOutcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 100,
    repoRoot: '/tmp/repo',
    repository: makeRepository(auditOnly.properties),
  })
  assert.equal(auditOutcome.mergeConfirmed, true)
  assert.equal(auditOnly.savedRecords[0]?.phase, 'enabling-audit-exemption')

  const noExemptions = setupHarness({
    'disable-github-actions-security': 'true',
    'temporarily-doesnt-touch-customers': 'true',
  })
  const directOutcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 101,
    repoRoot: '/tmp/repo',
    repository: makeRepository(noExemptions.properties),
  })
  assert.equal(directOutcome.mergeConfirmed, true)
  assert.equal(directOutcome.protectionsRestored, true)
  assert.equal(noExemptions.savedRecords[0]?.phase, 'merging')
  assert.equal(noExemptions.patchedHistory.length, 0)
})

test('runAdminMergeTransaction aborts cleanly when GitHub does not confirm exemptions', () => {
  const harness = setupHarness()
  mockState.patchProperties = (_dest, patch) => {
    harness.patchedHistory.push({ ...patch })
    // Leave properties unchanged so verification fails.
  }

  const outcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: true,
    preMergeRunId: 102,
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })

  assert.equal(outcome.mergeConfirmed, false)
  assert.equal(outcome.protectionsRestored, true)
  assert.equal(outcome.recoveryCleared, true)
  assert.equal(harness.mergeCalls.length, 0)
  assert.match(
    outcome.error ?? '',
    /GitHub did not confirm the admin delivery exemptions\./,
  )
  assert.match(
    outcome.error ?? '',
    /The pull request was not merged\. The recovery record was cleared after confirming no delivery\./,
  )
})

test('runAdminMergeTransaction aborts when immediate PR eligibility or merge tuple changes', () => {
  const ineligible = setupHarness({
    'disable-github-actions-security': 'true',
  })
  mockState.readPullRequest = () => makePull({ mergeable: false })
  const outcome1 = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 103,
    repoRoot: '/tmp/repo',
    repository: makeRepository(ineligible.properties),
  })
  assert.equal(outcome1.mergeConfirmed, false)
  assert.match(
    outcome1.error ?? '',
    /Pull request head or base changed immediately before merge\./,
  )

  const changedTuple = setupHarness({
    'disable-github-actions-security': 'true',
  })
  mockState.readPullRequest = () => makePull({ baseSha: SHA_OTHER_BASE })
  const outcome2 = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 104,
    repoRoot: '/tmp/repo',
    repository: makeRepository(changedTuple.properties),
  })
  assert.equal(outcome2.mergeConfirmed, false)
  assert.match(
    outcome2.error ?? '',
    /Pull request head or base changed immediately before merge\./,
  )
})

test('runAdminMergeTransaction confirms merge even if mergePullRequest throws when receipt confirms delivery', () => {
  setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.mergePullRequest = () => {
    throw new Error('HTTP 502 gateway timeout')
  }

  const outcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 105,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })

  assert.equal(outcome.mergeConfirmed, true)
  assert.equal(outcome.mergeCommitSha, SHA_MERGE)
  assert.equal(outcome.error, undefined)
})

test('runAdminMergeTransaction marks delivery unknown when post-start merge receipt is unconfirmed or throws', () => {
  const harness = setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.mergePullRequest = () => {
    throw new Error('gh pr merge failed')
  }
  mockState.resolveMergeDelivery = () => ({ kind: 'not-delivered' })

  const outcome = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 106,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })

  assert.equal(outcome.mergeConfirmed, false)
  assert.equal(outcome.recoveryCleared, false)
  assert.equal(harness.storedRecord?.phase, 'delivery-unknown')
  assert.match(outcome.error ?? '', /gh pr merge failed/)
  assert.match(
    outcome.error ?? '',
    /Merge delivery is unknown\. Inspect the saved PR receipt before any retry\./,
  )

  // Also cover writeAdminPushRecovery throwing on operationStarted = true
  setupHarness({ 'disable-github-actions-security': 'true' })
  let writeCount = 0
  mockState.writeRecovery = record => {
    writeCount += 1
    if (writeCount === 2) {
      throw new Error('sqlite busy')
    }
    harness.storedRecord = structuredClone(record)
  }
  const outcome2 = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 107,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })
  assert.equal(outcome2.mergeConfirmed, false)
  assert.match(outcome2.error ?? '', /sqlite busy/)
  assert.match(outcome2.error ?? '', /Merge delivery is unknown/)
})

test('runAdminMergeTransaction handles protection restoration failures and journal write failures', () => {
  const harness = setupHarness()
  let patchCount = 0
  mockState.patchProperties = (_dest, patch) => {
    patchCount += 1
    if (patchCount === 1) {
      Object.assign(harness.properties, patch)
      return
    }
    throw new Error('patch restore failed')
  }
  mockState.readPullRequest = () => makePull({ mergeable: false })

  const outcome1 = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: true,
    preMergeRunId: 108,
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })

  assert.equal(outcome1.protectionsRestored, false)
  assert.equal(outcome1.recoveryCleared, false)
  assert.equal(harness.storedRecord?.phase, 'restoration-pending')
  assert.match(outcome1.error ?? '', /patch restore failed/)
  assert.match(
    outcome1.error ?? '',
    /The pull request was not merged\. Protection recovery remains pending\./,
  )

  // Delivered merge where restore fails AND recovery journal update fails
  const harness2 = setupHarness()
  let patchCount2 = 0
  mockState.patchProperties = (_dest, patch) => {
    patchCount2 += 1
    if (patchCount2 === 1) {
      Object.assign(harness2.properties, patch)
      return
    }
    throw new Error('restore boom')
  }
  mockState.writeRecovery = record => {
    if (record.phase === 'restoration-pending') {
      throw new Error('disk full')
    }
    harness2.storedRecord = structuredClone(record)
  }

  const outcome2 = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: true,
    preMergeRunId: 109,
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })

  assert.equal(outcome2.mergeConfirmed, true)
  assert.equal(outcome2.protectionsRestored, false)
  assert.equal(outcome2.recoveryCleared, false)
  assert.equal(outcome2.postMergeCi.persisted, true)
  assert.deepEqual(harness2.followupCalls[0]?.options, {
    protectionsRestored: false,
  })
  assert.match(
    outcome2.error ?? '',
    /Protection restore failed \(restore boom\); recovery state update failed \(disk full\)\.; recovery journal update failed: disk full/,
  )
})

test('runAdminMergeTransaction surfaces followup and recovery-clear errors in finalization', () => {
  // 1. recordAdminMergeFollowup throws
  setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.recordFollowup = () => {
    throw new Error('followup write failed')
  }
  const followupFail = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 110,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })
  assert.equal(followupFail.postMergeCi.persisted, false)
  assert.equal(followupFail.postMergeCi.error, 'followup write failed')
  assert.equal(followupFail.recoveryCleared, false)
  assert.match(followupFail.error ?? '', /followup write failed/)

  // 2. writeAdminPushRecovery throws when persisting delivery-unknown
  setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.resolveMergeDelivery = () => ({ kind: 'unknown' })
  const originalWrite = mockState.writeRecovery
  mockState.writeRecovery = record => {
    if (record.phase === 'delivery-unknown') {
      throw new Error('db locked')
    }
    originalWrite(record)
  }
  const unknownFail = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 111,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })
  assert.match(
    unknownFail.postMergeCi.error ?? '',
    /Could not retain unknown delivery state: db locked/,
  )

  // 3. deleteAdminPushRecovery throws after delivered merge
  setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.deleteRecovery = () => {
    throw new Error('delete failed')
  }
  const clearDeliveredFail = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 112,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })
  assert.equal(clearDeliveredFail.recoveryCleared, false)
  assert.match(
    clearDeliveredFail.postMergeCi.error ?? '',
    /Merge and post-merge CI receipt are confirmed, but recovery state could not be cleared: delete failed/,
  )

  // 4. deleteAdminPushRecovery throws after not-delivered merge
  setupHarness({ 'disable-github-actions-security': 'true' })
  mockState.readPullRequest = () => makePull({ mergeable: false })
  mockState.deleteRecovery = () => {
    throw new Error('delete failed')
  }
  const clearNotDeliveredFail = runAdminMergeTransaction({
    baseBranch: 'main',
    beforeMerge: makePull(),
    destination: makeDestination(),
    expectedSource: SHA_HEAD,
    needsReview: false,
    preMergeRunId: 113,
    repoRoot: '/tmp/repo',
    repository: makeRepository({ 'disable-github-actions-security': 'true' }),
  })
  assert.equal(clearNotDeliveredFail.recoveryCleared, false)
  assert.match(
    clearNotDeliveredFail.postMergeCi.error ?? '',
    /No merge was delivered, but recovery state could not be cleared: delete failed/,
  )
})

test('recoverAdminProtectionForDestination returns repository directly when no recovery record exists', () => {
  setupHarness()
  const provided = makeRepository()
  assert.equal(
    recoverAdminProtectionForDestination({
      destination: makeDestination(),
      repoRoot: '/tmp/repo',
      repository: provided,
    }),
    provided,
  )

  const fetched = recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
  })
  assert.deepEqual(fetched, makeRepository())
})

test('recoverAdminProtectionForDestination resolves push recovery outcomes', () => {
  const basePushRecord: ExplicitAdminPushRecoveryRecord = {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: [],
    expectedRemoteSha: SHA_BASE,
    host: 'github.com',
    kind: 'push',
    operationId: 'op-push',
    originalProperties: {},
    owner: 'acme',
    phase: 'pushing',
    pushStarted: false,
    repo: 'widget',
    sourceSha: SHA_HEAD,
    version: 1,
    visibility: 'public',
  }

  // 1. pushStarted: false -> not-delivered
  const h1 = setupHarness()
  h1.storedRecord = basePushRecord
  recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
  })
  assert.deepEqual(h1.deletedKeys, ['github.com/acme/widget'])

  // 2. pushStarted: true, remoteSha === sourceSha -> delivered
  const h2 = setupHarness()
  h2.storedRecord = { ...basePushRecord, pushStarted: true }
  mockState.readRemoteSha = () => SHA_HEAD
  recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })
  assert.deepEqual(h2.deletedKeys, ['github.com/acme/widget'])

  // 3. pushStarted: true, remoteSha === expectedRemoteSha -> not-delivered
  const h3 = setupHarness()
  h3.storedRecord = { ...basePushRecord, pushStarted: true }
  mockState.readRemoteSha = () => SHA_BASE
  recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
    repository: makeRepository(),
  })
  assert.deepEqual(h3.deletedKeys, ['github.com/acme/widget'])

  // 4. pushStarted: true, remoteSha mismatch -> unknown -> throws
  const h4 = setupHarness()
  h4.storedRecord = { ...basePushRecord, pushStarted: true }
  mockState.readRemoteSha = () => SHA_OTHER_BASE
  assert.throws(
    () =>
      recoverAdminProtectionForDestination({
        destination: makeDestination(),
        repoRoot: '/tmp/repo',
        repository: makeRepository(),
      }),
    /Previous admin push protections are restored, but delivery remains unknown/,
  )
  assert.equal(h4.storedRecord?.phase, 'delivery-unknown')
})

test('recoverAdminProtectionForDestination restores properties and resolves merge recovery outcomes', () => {
  const baseMergeRecord: AdminMergeRecoveryRecord = {
    baseBranch: 'main',
    baseRepo: 'acme/widget',
    baseSha: SHA_BASE,
    changedProperties: ['temporarily-doesnt-touch-customers'],
    expectedHeadSha: SHA_HEAD,
    followupRepoRoot: '/tmp/repo',
    host: 'github.com',
    kind: 'merge',
    operationId: 'op-merge',
    operationStarted: true,
    originalProperties: { 'temporarily-doesnt-touch-customers': 'false' },
    owner: 'acme',
    phase: 'merging',
    pr: 42,
    repo: 'widget',
    version: 1,
    visibility: 'public',
  }

  // 1. Delivered merge recovery restores protections and persists followup
  const h1 = setupHarness({ 'temporarily-doesnt-touch-customers': 'true' })
  h1.storedRecord = baseMergeRecord
  mockState.resolveMergeDelivery = () => ({
    kind: 'delivered',
    mergeSha: SHA_MERGE,
  })
  const repo1 = recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
  })
  assert.equal(repo1.properties['temporarily-doesnt-touch-customers'], 'false')
  assert.equal(h1.followupCalls.length, 1)
  assert.equal(h1.followupCalls[0]?.mergeSha, SHA_MERGE)
  assert.deepEqual(h1.deletedKeys, ['github.com/acme/widget'])

  // 2. Not-delivered merge recovery clears recovery
  const h2 = setupHarness({ 'temporarily-doesnt-touch-customers': 'false' })
  h2.storedRecord = baseMergeRecord
  mockState.resolveMergeDelivery = () => ({ kind: 'not-delivered' })
  recoverAdminProtectionForDestination({
    destination: makeDestination(),
    repoRoot: '/tmp/repo',
    repository: makeRepository(h2.properties),
  })
  assert.deepEqual(h2.deletedKeys, ['github.com/acme/widget'])

  // 3. Unknown merge recovery saves delivery-unknown and throws
  const h3 = setupHarness({ 'temporarily-doesnt-touch-customers': 'false' })
  h3.storedRecord = baseMergeRecord
  mockState.resolveMergeDelivery = () => ({ kind: 'unknown' })
  assert.throws(
    () =>
      recoverAdminProtectionForDestination({
        destination: makeDestination(),
        repoRoot: '/tmp/repo',
        repository: makeRepository(h3.properties),
      }),
    /Previous admin merge protections are restored, but delivery remains unknown/,
  )
  assert.equal(h3.storedRecord?.phase, 'delivery-unknown')
})
