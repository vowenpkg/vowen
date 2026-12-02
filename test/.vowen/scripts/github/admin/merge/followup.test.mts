import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { AdminPushDestination } from '../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminMergeRecoveryRecord } from '../../../../../../.vowen/scripts/state/db.mts'

interface FollowupMockState {
  deliveredCalls: Array<{ branch: string; repoDir: string; sha: string }>
  destination: AdminPushDestination
  gitResult: {
    status: number
    stderr?: string | undefined
    stdout?: string | undefined
  }
  pendingCalls: Array<{
    branch: string
    options: unknown
    repoDir: string
    sha: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.adminMergeFollowupMocks')
const mockState: FollowupMockState = {
  deliveredCalls: [],
  destination: {
    host: 'github.com',
    owner: 'example-org',
    pushUrl: 'https://github.com/example-org/vowen.git',
    repo: 'vowen',
  },
  gitResult: { status: 0, stderr: '', stdout: '' },
  pendingCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:merge-followup-push-green') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeFollowupMocks')]
          export function recordDeliveredPush(repoDir, sha, branch) {
            state.deliveredCalls.push({ repoDir, sha, branch })
          }
          export function recordPendingPush(repoDir, sha, branch, options) {
            state.pendingCalls.push({ repoDir, sha, branch, options })
          }
        `,
      }
    }
    if (url === 'mock:merge-followup-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeFollowupMocks')]
          export function gitSync() {
            return state.gitResult
          }
        `,
      }
    }
    if (url === 'mock:merge-followup-push-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeFollowupMocks')]
          export function readAdminPushDestination() {
            return state.destination
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/admin/merge/followup.mts',
      )
    ) {
      if (
        specifier ===
        '../../../../../packages/ai/catalog/hooks/vowen/_shared/push/green.mts'
      ) {
        return { shortCircuit: true, url: 'mock:merge-followup-push-green' }
      }
      if (specifier === '../../../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:merge-followup-git-exec' }
      }
      if (specifier === '../push/git.mts') {
        return { shortCircuit: true, url: 'mock:merge-followup-push-git' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { captureAdminMergeFollowupRoot, recordAdminMergeFollowup } =
  await import('../../../../../../.vowen/scripts/github/admin/merge/followup.mts')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA256_A = 'c'.repeat(64)

function resetMocks(checkoutDir: string) {
  mockState.deliveredCalls.length = 0
  mockState.pendingCalls.length = 0
  mockState.destination = {
    host: 'github.com',
    owner: 'example-org',
    pushUrl: 'https://github.com/example-org/vowen.git',
    repo: 'vowen',
  }
  mockState.gitResult = {
    status: 0,
    stderr: '',
    stdout: `${checkoutDir}\n`,
  }
}

function makeRecord(
  checkoutDir: string,
  overrides: Partial<AdminMergeRecoveryRecord> = {},
): AdminMergeRecoveryRecord {
  return {
    baseBranch: 'main',
    baseRepo: 'example-org/vowen',
    baseSha: SHA_B,
    changedProperties: [],
    expectedHeadSha: SHA_A,
    followupRepoRoot: checkoutDir,
    host: 'github.com',
    kind: 'merge',
    operationId: 'op-1',
    operationStarted: true,
    originalProperties: {},
    owner: 'example-org',
    phase: 'merging',
    pr: 42,
    repo: 'vowen',
    ...overrides,
  }
}

test('captureAdminMergeFollowupRoot resolves and validates checkout root', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-followup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkoutDir = path.join(dir, 'repo')
  mkdirSync(checkoutDir)
  resetMocks(checkoutDir)

  const resolved = captureAdminMergeFollowupRoot(
    path.join(checkoutDir, '.'),
    mockState.destination,
  )
  assert.equal(resolved, path.resolve(checkoutDir))
})

test('recordAdminMergeFollowup handles delivered and pending protection outcomes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-followup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkoutDir = realpathSync(dir)
  resetMocks(checkoutDir)

  const record = makeRecord(checkoutDir, {
    confirmedMergeSha: SHA_A.toUpperCase(),
  })
  recordAdminMergeFollowup(record, SHA_A, { protectionsRestored: true })
  assert.deepEqual(mockState.deliveredCalls, [
    { branch: 'main', repoDir: checkoutDir, sha: SHA_A },
  ])

  recordAdminMergeFollowup(makeRecord(checkoutDir), SHA256_A)
  assert.deepEqual(mockState.pendingCalls, [
    {
      branch: 'main',
      options: { delivery: 'delivered', protectionsRestored: false },
      repoDir: checkoutDir,
      sha: SHA256_A,
    },
  ])
})

test('recordAdminMergeFollowup rejects missing root, invalid SHA, and SHA mismatch', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-followup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  resetMocks(dir)

  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(dir, { followupRepoRoot: undefined }),
        SHA_A,
      ),
    /lacks its original post-merge CI checkout/,
  )
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(dir), 'not-a-sha'),
    /has an invalid squash SHA/,
  )
  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(dir, { confirmedMergeSha: SHA_B }),
        SHA_A,
      ),
    /Confirmed admin merge SHA changed during recovery/,
  )
})

test('validateAdminMergeFollowupRoot rejects invalid paths, files, non-git roots, and destination mismatches', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-followup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const realDir = realpathSync(dir)
  const filePath = path.join(realDir, 'file.txt')
  writeFileSync(filePath, 'hello')
  const otherDir = path.join(realDir, 'other')
  mkdirSync(otherDir)
  resetMocks(realDir)

  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(realDir, { followupRepoRoot: 'relative/path' }),
        SHA_A,
      ),
    /Admin merge follow-up checkout path is invalid/,
  )
  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(realDir, { followupRepoRoot: `${realDir}/sub/..` }),
        SHA_A,
      ),
    /Admin merge follow-up checkout path is invalid/,
  )
  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(realDir, { followupRepoRoot: `/tmp/\u0001bad` }),
        SHA_A,
      ),
    /Admin merge follow-up checkout path is invalid/,
  )
  assert.throws(
    () =>
      recordAdminMergeFollowup(
        makeRecord(realDir, { followupRepoRoot: filePath }),
        SHA_A,
      ),
    /Admin merge follow-up checkout is not a directory/,
  )

  mockState.gitResult = {
    status: 1,
    stderr: 'fatal: not a git repository',
    stdout: '',
  }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /Admin merge follow-up path is not a Git checkout root.*fatal: not a git repository/,
  )

  mockState.gitResult = { status: 0, stderr: undefined, stdout: undefined }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /Admin merge follow-up path is not a Git checkout root/,
  )

  mockState.gitResult = { status: 0, stderr: '', stdout: otherDir }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /Admin merge follow-up path is not a Git checkout root/,
  )

  resetMocks(realDir)
  mockState.destination = { ...mockState.destination, host: 'enterprise.local' }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /origin does not match the recovery destination/,
  )

  resetMocks(realDir)
  mockState.destination = { ...mockState.destination, owner: 'other-org' }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /origin does not match the recovery destination/,
  )

  resetMocks(realDir)
  mockState.destination = { ...mockState.destination, repo: 'other-repo' }
  assert.throws(
    () => recordAdminMergeFollowup(makeRecord(realDir), SHA_A),
    /origin does not match the recovery destination/,
  )
})
