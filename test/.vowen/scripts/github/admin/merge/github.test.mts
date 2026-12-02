import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { AdminPushDestination } from '../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminMergeRecoveryRecord } from '../../../../../../.vowen/scripts/state/db.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface MockResult {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface GithubMockState {
  repository: {
    admin: boolean
    branch: string
    host: string
    owner: string
    properties: Record<string, string | null>
    repo: string
    visibility: 'internal' | 'private' | 'public'
  }
  spawnCalls: SpawnCall[]
  spawnQueue: MockResult[]
}

const MOCK_KEY = Symbol.for('vowen.test.adminMergeGithubMocks')
const mockState: GithubMockState = {
  repository: {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'example-org',
    properties: {},
    repo: 'vowen',
    visibility: 'public',
  },
  spawnCalls: [],
  spawnQueue: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:merge-github-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeGithubMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnQueue.shift() ?? { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:merge-github-push-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeGithubMocks')]
          export function readAdminPushRepository() {
            return state.repository
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/admin/merge/github.mts',
      )
    ) {
      if (specifier === '../../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:merge-github-child-process' }
      }
      if (specifier === '../push/github.mts') {
        return { shortCircuit: true, url: 'mock:merge-github-push-github' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  mergePullRequest,
  readPullRequest,
  readPullRequestChecks,
  readVerifiedCommit,
  repositoryName,
  resolveAdminMergeDelivery,
  verifyAdmin,
} =
  await import('../../../../../../.vowen/scripts/github/admin/merge/github.mts')

const DEST: AdminPushDestination = {
  host: 'github.com',
  owner: 'example-org',
  pushUrl: 'https://github.com/example-org/vowen.git',
  repo: 'vowen',
}
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

function resetMocks() {
  mockState.spawnCalls.length = 0
  mockState.spawnQueue.length = 0
  mockState.repository = {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'example-org',
    properties: {},
    repo: 'vowen',
    visibility: 'public',
  }
}

test('readPullRequest parses valid response and normalizes missing/non-string fields', () => {
  resetMocks()
  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      base: {
        ref: 'main',
        repo: { full_name: 'example-org/vowen' },
        sha: SHA_B,
      },
      draft: true,
      head: { ref: 'feat/x', sha: SHA_A },
      merge_commit_sha: SHA_C,
      mergeable: true,
      merged: true,
      number: 42,
      state: 'open',
    }),
  })
  const full = readPullRequest(DEST, 42)
  assert.deepEqual(full, {
    baseRef: 'main',
    baseRepo: 'example-org/vowen',
    baseSha: SHA_B,
    draft: true,
    headRef: 'feat/x',
    headSha: SHA_A,
    mergeCommitSha: SHA_C,
    mergeable: true,
    merged: true,
    number: 42,
    state: 'open',
  })
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'api',
    'repos/example-org/vowen/pulls/42',
  ])

  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      base: { ref: 1, repo: { full_name: 2 }, sha: 3 },
      draft: 'no',
      head: { ref: 4, sha: 5 },
      merge_commit_sha: 6,
      mergeable: false,
      merged: 'no',
      number: '42',
      state: null,
    }),
  })
  const fallbackFalse = readPullRequest(DEST, 42)
  assert.deepEqual(fallbackFalse, {
    baseRef: '',
    baseRepo: '',
    baseSha: '',
    draft: false,
    headRef: '',
    headSha: '',
    mergeCommitSha: undefined,
    mergeable: false,
    merged: false,
    number: 0,
    state: '',
  })

  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      base: {
        ref: 'main',
        repo: { full_name: 'example-org/vowen' },
        sha: SHA_B,
      },
      head: { ref: 'feat', sha: SHA_A },
      mergeable: null,
    }),
  })
  assert.equal(readPullRequest(DEST, 42).mergeable, undefined)
})

test('readPullRequest surfaces gh exit errors, invalid JSON, and non-object records', () => {
  resetMocks()
  mockState.spawnQueue.push({ status: 1, stderr: 'forbidden' })
  assert.throws(
    () => readPullRequest(DEST, 1),
    /GitHub read failed\. Saw: forbidden\./,
  )

  mockState.spawnQueue.push({ status: 2, stderr: undefined })
  assert.throws(
    () => readPullRequest(DEST, 1),
    /GitHub read failed\. Saw: gh exit 2\./,
  )

  mockState.spawnQueue.push({ status: null, stderr: '' })
  assert.throws(
    () => readPullRequest(DEST, 1),
    /GitHub read failed\. Saw: gh exit 1\./,
  )

  mockState.spawnQueue.push({ status: 0, stdout: undefined })
  assert.throws(
    () => readPullRequest(DEST, 1),
    /GitHub returned invalid JSON for an admin merge read\./,
  )

  mockState.spawnQueue.push({ status: 0, stdout: '[]' })
  assert.throws(
    () => readPullRequest(DEST, 1),
    /GitHub returned an invalid admin merge record\./,
  )
})

test('resolveAdminMergeDelivery classifies delivered receipts and falls back on read failure', () => {
  resetMocks()
  const record: AdminMergeRecoveryRecord = {
    baseBranch: 'main',
    baseRepo: 'example-org/vowen',
    baseSha: SHA_B,
    changedProperties: [],
    expectedHeadSha: SHA_A,
    host: 'github.com',
    kind: 'merge',
    operationId: 'op-1',
    operationStarted: true,
    originalProperties: {},
    owner: 'example-org',
    phase: 'merging',
    pr: 42,
    repo: 'vowen',
  }

  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      base: {
        ref: 'main',
        repo: { full_name: 'example-org/vowen' },
        sha: SHA_B,
      },
      head: { ref: 'feat/x', sha: SHA_A },
      merge_commit_sha: SHA_C,
      merged: true,
      number: 42,
      state: 'closed',
    }),
  })
  assert.deepEqual(resolveAdminMergeDelivery(DEST, record), {
    kind: 'delivered',
    mergeSha: SHA_C,
  })

  mockState.spawnQueue.push({ status: 1, stderr: 'network failure' })
  assert.deepEqual(resolveAdminMergeDelivery(DEST, record), { kind: 'unknown' })

  mockState.spawnQueue.push({ status: 1, stderr: 'network failure' })
  assert.deepEqual(
    resolveAdminMergeDelivery(DEST, { ...record, operationStarted: false }),
    { kind: 'not-delivered' },
  )
})

test('verifyAdmin returns default branch for admins and throws otherwise', () => {
  resetMocks()
  assert.equal(verifyAdmin(DEST), 'main')

  mockState.repository = { ...mockState.repository, admin: false }
  assert.throws(
    () => verifyAdmin(DEST),
    /The authenticated GitHub account lacks live repository admin permission\./,
  )
})

test('readVerifiedCommit returns sha and verified boolean with safe fallbacks', () => {
  resetMocks()
  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      commit: { verification: { verified: true } },
      sha: SHA_A,
    }),
  })
  assert.deepEqual(readVerifiedCommit(DEST, SHA_A), {
    sha: SHA_A,
    verified: true,
  })
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'api',
    `repos/example-org/vowen/commits/${SHA_A}`,
  ])

  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify({
      commit: { verification: { verified: 'yes' } },
      sha: 123,
    }),
  })
  assert.deepEqual(readVerifiedCommit(DEST, SHA_A), {
    sha: '',
    verified: false,
  })
})

test('readPullRequestChecks, mergePullRequest, and repositoryName invoke expected gh args', () => {
  resetMocks()
  mockState.spawnQueue.push({
    status: 0,
    stdout: JSON.stringify([{ bucket: 'pass', name: 'ci' }]),
  })
  assert.deepEqual(readPullRequestChecks(DEST, 42), [
    { bucket: 'pass', name: 'ci' },
  ])
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'pr',
    'checks',
    '42',
    '--repo',
    'example-org/vowen',
    '--json',
    'name,state,bucket,workflow,link',
  ])

  mockState.spawnQueue.push({ status: 0, stdout: '' })
  mergePullRequest(DEST, 42, SHA_A)
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    'pr',
    'merge',
    '42',
    '--repo',
    'example-org/vowen',
    '--squash',
    '--admin',
    '--match-head-commit',
    SHA_A,
  ])

  assert.equal(repositoryName(DEST), 'example-org/vowen')
})
