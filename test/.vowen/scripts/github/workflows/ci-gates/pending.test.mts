import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { persistAdminPushCiReceipt } from '../../../../../../.vowen/scripts/github/workflows/ci-gates/pending.mts'
import { normalizePath } from '../../../../../../.vowen/scripts/paths/normalize.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import {
  closeVowenState,
  openVowenState,
} from '../../../../../../.vowen/scripts/state/db.mts'

const SHA1_A = 'a'.repeat(40)
const SHA1_B = 'B'.repeat(40)
const SHA256_A = '0123456789abcdef'.repeat(4)

function setupIsolatedState(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-pending-'))
  const stateDir = path.join(dir, 'state')
  closeVowenState()
  setPath('socket-state-dir', stateDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

interface PendingPushRow {
  repo: string
  sha: string
  branch: string
  delivery: string
  protections_restored: number
  verification_policy: string
}

function readQueueRows(): PendingPushRow[] {
  const db = openVowenState()
  return db
    .prepare(
      'SELECT repo, sha, branch, delivery, protections_restored, verification_policy FROM pending_push_green_queue ORDER BY id',
    )
    .all() as unknown as PendingPushRow[]
}

test('persistAdminPushCiReceipt rejects invalid commit SHAs and empty branches', () => {
  for (const [sha, branch] of [
    ['', 'main'],
    ['abc123', 'main'],
    ['g'.repeat(40), 'main'],
    ['a'.repeat(41), 'main'],
    ['a'.repeat(63), 'main'],
    [SHA1_A, ''],
    [SHA256_A, ''],
  ] as const) {
    assert.throws(
      () => persistAdminPushCiReceipt('/tmp/repo', sha, branch),
      /Pending CI receipt requires a full commit ID and branch\./,
    )
  }
})

test('persistAdminPushCiReceipt creates queue table and stores normalized repo with SHA-1 and SHA-256', t => {
  const dir = setupIsolatedState(t)
  const rawRepo = path.join(dir, 'repos', 'one', '..', 'one')
  const expectedRepo = normalizePath(path.resolve(rawRepo))

  persistAdminPushCiReceipt(rawRepo, SHA1_A, 'main')
  persistAdminPushCiReceipt(path.join(dir, 'repos', 'two'), SHA256_A, 'release')

  const rows = readQueueRows()
  assert.deepEqual(
    rows.map(row => ({ ...row })),
    [
      {
        repo: expectedRepo,
        sha: SHA1_A,
        branch: 'main',
        delivery: 'delivered',
        protections_restored: 1,
        verification_policy: 'focused-tests',
      },
      {
        repo: normalizePath(path.resolve(dir, 'repos', 'two')),
        sha: SHA256_A,
        branch: 'release',
        delivery: 'delivered',
        protections_restored: 1,
        verification_policy: 'focused-tests',
      },
    ],
  )
})

test('persistAdminPushCiReceipt supersedes prior delivered restored receipts for same repo and branch only', t => {
  const dir = setupIsolatedState(t)
  const repoOne = path.join(dir, 'repo-one')
  const repoTwo = path.join(dir, 'repo-two')
  const normalizedRepoOne = normalizePath(path.resolve(repoOne))
  const normalizedRepoTwo = normalizePath(path.resolve(repoTwo))

  persistAdminPushCiReceipt(repoOne, SHA1_A, 'main')
  persistAdminPushCiReceipt(repoOne, SHA256_A, 'other-branch')
  persistAdminPushCiReceipt(repoTwo, SHA1_A, 'main')

  const db = openVowenState()
  db.prepare(
    `INSERT INTO pending_push_green_queue
      (repo, sha, branch, delivery, protections_restored, verification_policy)
      VALUES (?, ?, ?, 'unknown', 1, 'focused-tests')`,
  ).run(normalizedRepoOne, 'c'.repeat(40), 'main')
  db.prepare(
    `INSERT INTO pending_push_green_queue
      (repo, sha, branch, delivery, protections_restored, verification_policy)
      VALUES (?, ?, ?, 'delivered', 0, 'focused-tests')`,
  ).run(normalizedRepoOne, 'd'.repeat(40), 'main')

  persistAdminPushCiReceipt(repoOne, SHA1_B, 'main')

  const rows = readQueueRows().map(row => ({ ...row }))
  assert.deepEqual(rows, [
    {
      repo: normalizedRepoOne,
      sha: SHA256_A,
      branch: 'other-branch',
      delivery: 'delivered',
      protections_restored: 1,
      verification_policy: 'focused-tests',
    },
    {
      repo: normalizedRepoTwo,
      sha: SHA1_A,
      branch: 'main',
      delivery: 'delivered',
      protections_restored: 1,
      verification_policy: 'focused-tests',
    },
    {
      repo: normalizedRepoOne,
      sha: 'c'.repeat(40),
      branch: 'main',
      delivery: 'unknown',
      protections_restored: 1,
      verification_policy: 'focused-tests',
    },
    {
      repo: normalizedRepoOne,
      sha: 'd'.repeat(40),
      branch: 'main',
      delivery: 'delivered',
      protections_restored: 0,
      verification_policy: 'focused-tests',
    },
    {
      repo: normalizedRepoOne,
      sha: SHA1_B,
      branch: 'main',
      delivery: 'delivered',
      protections_restored: 1,
      verification_policy: 'focused-tests',
    },
  ])
})

test('persistAdminPushCiReceipt updates existing matching (repo, sha, branch) row on conflict', t => {
  const dir = setupIsolatedState(t)
  const repo = path.join(dir, 'repo')
  const normalizedRepo = normalizePath(path.resolve(repo))

  // Seed table via a different branch, then insert a non-delivered row for the target key.
  persistAdminPushCiReceipt(repo, SHA256_A, 'seed')
  const db = openVowenState()
  db.prepare(
    `INSERT INTO pending_push_green_queue
      (repo, sha, branch, delivery, protections_restored, verification_policy)
      VALUES (?, ?, ?, 'unknown', 0, 'full-suite')`,
  ).run(normalizedRepo, SHA1_A, 'main')

  persistAdminPushCiReceipt(repo, SHA1_A, 'main')

  const rows = readQueueRows().filter(row => row.branch === 'main')
  assert.deepEqual(
    rows.map(row => ({ ...row })),
    [
      {
        repo: normalizedRepo,
        sha: SHA1_A,
        branch: 'main',
        delivery: 'delivered',
        protections_restored: 1,
        verification_policy: 'focused-tests',
      },
    ],
  )
})
