import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { PullRequestState } from '../../../../../../.vowen/scripts/github/admin/merge/model.mts'
import type { AdminPushDestination } from '../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminPushRepository } from '../../../../../../.vowen/scripts/github/admin/push/github.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/github/admin/merge/run.mts',
    import.meta.url,
  ),
)

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

interface RunMockState {
  destinationQueue: AdminPushDestination[]
  isVowenRepo: boolean
  lockReleases: number
  logs: Array<{ level: 'error' | 'log'; message: string }>
  needsReview: boolean
  pullQueue: PullRequestState[]
  repoQueue: AdminPushRepository[]
  rulesetRepo: AdminPushRepository
  transactionOutcome: {
    baseBranch: string
    error: string | undefined
    headSha: string
    mergeCommitSha: string | undefined
    mergeConfirmed: boolean
    postMergeCi: {
      error: string | undefined
      persisted: boolean
      status: 'pending'
    }
    pr: number
    protectionsRestored: boolean
    recoveryCleared: boolean
    repository: string
  }
  verifiedCommit: { sha: string; verified: boolean }
  verifyAdminBranch: string
  waitRunId: number
}

const DEFAULT_DEST: AdminPushDestination = {
  host: 'github.com',
  owner: 'example-org',
  pushUrl: 'https://github.com/example-org/vowen.git',
  repo: 'vowen',
}

function makeRepo(
  overrides: Partial<AdminPushRepository> = {},
): AdminPushRepository {
  return {
    admin: true,
    branch: 'main',
    host: 'github.com',
    owner: 'example-org',
    properties: {},
    repo: 'vowen',
    visibility: 'public',
    ...overrides,
  }
}

function makePull(overrides: Partial<PullRequestState> = {}): PullRequestState {
  return {
    baseRef: 'main',
    baseRepo: 'example-org/vowen',
    baseSha: SHA_B,
    draft: false,
    headRef: 'feat/test',
    headSha: SHA_A,
    mergeCommitSha: undefined,
    mergeable: true,
    merged: false,
    number: 42,
    state: 'open',
    ...overrides,
  }
}

const MOCK_KEY = Symbol.for('vowen.test.adminMergeRunMocks')
const mockState: RunMockState = {
  destinationQueue: [],
  isVowenRepo: true,
  lockReleases: 0,
  logs: [],
  needsReview: false,
  pullQueue: [],
  repoQueue: [],
  rulesetRepo: makeRepo(),
  transactionOutcome: {
    baseBranch: 'main',
    error: undefined,
    headSha: SHA_A,
    mergeCommitSha: SHA_C,
    mergeConfirmed: true,
    postMergeCi: { error: undefined, persisted: true, status: 'pending' },
    pr: 42,
    protectionsRestored: true,
    recoveryCleared: true,
    repository: 'example-org/vowen',
  },
  verifiedCommit: { sha: SHA_A, verified: true },
  verifyAdminBranch: 'main',
  waitRunId: 9001,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function resetMocks() {
  mockState.destinationQueue = [
    { ...DEFAULT_DEST },
    { ...DEFAULT_DEST },
    { ...DEFAULT_DEST },
  ]
  mockState.isVowenRepo = true
  mockState.lockReleases = 0
  mockState.logs = []
  mockState.needsReview = false
  mockState.pullQueue = [makePull(), makePull()]
  mockState.repoQueue = [makeRepo()]
  mockState.rulesetRepo = makeRepo()
  mockState.transactionOutcome = {
    baseBranch: 'main',
    error: undefined,
    headSha: SHA_A,
    mergeCommitSha: SHA_C,
    mergeConfirmed: true,
    postMergeCi: { error: undefined, persisted: true, status: 'pending' },
    pr: 42,
    protectionsRestored: true,
    recoveryCleared: true,
    repository: 'example-org/vowen',
  }
  mockState.verifiedCommit = { sha: SHA_A, verified: true }
  mockState.verifyAdminBranch = 'main'
  mockState.waitRunId = 9001
}

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:merge-run-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function getDefaultLogger() {
            return {
              log: message => state.logs.push({ level: 'log', message }),
              error: message => state.logs.push({ level: 'error', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:merge-run-ci-delivery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export async function waitForExactCiRun() {
            return state.waitRunId
          }
          export async function readPassingExactCiRun() {
            return { runId: state.waitRunId }
          }
        `,
      }
    }
    if (url === 'mock:merge-run-ci-source') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function readCiWorkflowPolicy() {
            return { requiredJobs: ['ci'] }
          }
        `,
      }
    }
    if (url === 'mock:merge-run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = '/mock/repo-root'`,
      }
    }
    if (url === 'mock:merge-run-lock-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function adminPushLockPath() { return '/mock/lock' }`,
      }
    }
    if (url === 'mock:merge-run-push-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function readAdminPushDestination() {
            return state.destinationQueue.shift()
          }
        `,
      }
    }
    if (url === 'mock:merge-run-vowen-repos') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function isVowenOwnerRepo() {
            return state.isVowenRepo
          }
        `,
      }
    }
    if (url === 'mock:merge-run-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function acquireAdminPushLock() {
            return {
              release() {
                state.lockReleases += 1
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:merge-run-push-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function readAdminPushRepository() {
            return state.repoQueue.shift()
          }
          export async function readAdminPushRepositoryAndRulesetList() {
            return {
              repository: state.rulesetRepo,
              rulesetList: { body: '[]', headers: {}, status: 200 },
            }
          }
          export async function verifyAdminPushPullRequestRule() {}
        `,
      }
    }
    if (url === 'mock:merge-run-push-tx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function assertRepositoryPolicy() {
            return state.needsReview
          }
          export function repositoryMatchesDestination(repo, dest) {
            return (
              repo.host.toLowerCase() === dest.host.toLowerCase() &&
              repo.owner.toLowerCase() === dest.owner.toLowerCase() &&
              repo.repo.toLowerCase() === dest.repo.toLowerCase()
            )
          }
        `,
      }
    }
    if (url === 'mock:merge-run-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function readPullRequest() {
            return state.pullQueue.shift()
          }
          export function readVerifiedCommit() {
            return state.verifiedCommit
          }
          export function repositoryName(dest) {
            return dest.owner + '/' + dest.repo
          }
          export function verifyAdmin() {
            return state.verifyAdminBranch
          }
        `,
      }
    }
    if (url === 'mock:merge-run-tx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminMergeRunMocks')]
          export function recoverAdminProtectionForDestination({ repository }) {
            return repository
          }
          export function runAdminMergeTransaction() {
            return state.transactionOutcome
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/admin/merge/run.mts')
    ) {
      const mapping: Record<string, string> = {
        '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts':
          'mock:merge-run-vowen-repos',
        '../../../ci/fix/delivery.mts': 'mock:merge-run-ci-delivery',
        '../../../ci/workflow-source.mts': 'mock:merge-run-ci-source',
        '../../../logger/default.mts': 'mock:merge-run-logger',
        '../../../paths.mts': 'mock:merge-run-paths',
        '../../../paths/github/admin/push/run.mts': 'mock:merge-run-lock-path',
        '../push/git.mts': 'mock:merge-run-push-git',
        '../push/github.mts': 'mock:merge-run-push-github',
        '../push/lock.mts': 'mock:merge-run-lock',
        '../push/transaction/run.mts': 'mock:merge-run-push-tx',
        './github.mts': 'mock:merge-run-github',
        './transaction/run.mts': 'mock:merge-run-tx',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, runAdminMerge, SCRIPT_META } =
  await import('../../../../../../.vowen/scripts/github/admin/merge/run.mts')

test('runAdminMerge completes successfully when all checks and locks remain consistent', async () => {
  resetMocks()
  const outcome = await runAdminMerge({
    expectedSource: SHA_A,
    pr: 42,
    repoRoot: '/mock/repo-root',
  })
  assert.equal(outcome.mergeConfirmed, true)
  assert.equal(mockState.lockReleases, 2)
})

test('runAdminMerge rejects non-vowen repositories and recovery destination/identity errors', async () => {
  resetMocks()
  mockState.isVowenRepo = false
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /Admin merge is limited to vowen repositories\./,
  )

  resetMocks()
  mockState.destinationQueue[1] = { ...DEFAULT_DEST, repo: 'other' }
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /The admin merge destination changed before recovery\./,
  )
  assert.equal(mockState.lockReleases, 1)

  resetMocks()
  mockState.repoQueue[0] = makeRepo({ owner: 'wrong-org' })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /GitHub repository response does not match origin's admin merge destination\./,
  )

  resetMocks()
  mockState.repoQueue[0] = makeRepo({ admin: false })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /The authenticated GitHub account is not an administrator\./,
  )
})

test('runAdminMerge rejects ineligible PRs, unverified signatures, and mid-CI mutations', async () => {
  resetMocks()
  mockState.pullQueue[0] = makePull({ mergeable: false })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /Pull request is not open, mergeable, and bound/,
  )

  resetMocks()
  mockState.verifiedCommit = { sha: SHA_A, verified: false }
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /GitHub has not verified the exact pull request head signature\./,
  )

  resetMocks()
  mockState.destinationQueue[2] = { ...DEFAULT_DEST, host: 'other.host' }
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /The admin merge destination changed while CI was running\./,
  )
  assert.equal(mockState.lockReleases, 2)

  resetMocks()
  mockState.rulesetRepo = makeRepo({ branch: 'develop' })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /The default branch changed while CI was running\./,
  )

  resetMocks()
  mockState.pullQueue[1] = makePull({ baseSha: SHA_C })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /Pull request head or base changed while CI was running\./,
  )

  resetMocks()
  mockState.pullQueue[1] = makePull({ draft: true })
  await assert.rejects(
    () =>
      runAdminMerge({
        expectedSource: SHA_A,
        pr: 42,
        repoRoot: '/mock/repo-root',
      }),
    /Pull request head or base changed while CI was running\./,
  )
})

test('main handles text success, text failure variants, and --json output', async t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  assert.match(SCRIPT_META.describe, /squash-merges/)

  resetMocks()
  process.argv = ['node', SCRIPT_PATH, '--pr', '42', '--expected-source', SHA_A]
  const okResult = await main()
  assert.equal(okResult.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(mockState.logs[0]?.message ?? '', /Merged example-org\/vowen#42/)

  resetMocks()
  mockState.transactionOutcome = {
    ...mockState.transactionOutcome,
    error: 'boom',
    mergeCommitSha: SHA_C,
    protectionsRestored: false,
  }
  process.argv = ['node', SCRIPT_PATH, '--pr', '42', '--expected-source', SHA_A]
  const errWithSha = await main()
  assert.equal(errWithSha.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Admin merge incomplete for example-org\/vowen#42; merge SHA c{40}; boom/,
  )

  resetMocks()
  mockState.transactionOutcome = {
    ...mockState.transactionOutcome,
    error: undefined,
    mergeCommitSha: undefined,
    mergeConfirmed: false,
  }
  process.argv = ['node', SCRIPT_PATH, '--pr', '42', '--expected-source', SHA_A]
  const errNoSha = await main()
  assert.equal(errNoSha.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Admin merge incomplete for example-org\/vowen#42; protection recovery remains pending/,
  )

  resetMocks()
  process.argv = [
    'node',
    SCRIPT_PATH,
    '--pr',
    '42',
    '--expected-source',
    SHA_A,
    '--json',
  ]
  const jsonResult = await main()
  assert.equal(jsonResult.exitCode, 0)
  assert.equal(mockState.logs.length, 0)
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /squash-merges/)

  const mockFiles: Record<string, string> = {
    'ci-delivery.mjs': `
      export async function waitForExactCiRun() { return 101 }
      export async function readPassingExactCiRun() { return { runId: 101 } }
    `,
    'ci-source.mjs': `
      export function readCiWorkflowPolicy() { return { requiredJobs: ['ci'] } }
    `,
    'github.mjs': `
      const pull = {
        baseRef: 'main',
        baseRepo: 'example-org/vowen',
        baseSha: ${JSON.stringify(SHA_B)},
        draft: false,
        headRef: 'feat/cli',
        headSha: ${JSON.stringify(SHA_A)},
        mergeCommitSha: undefined,
        mergeable: true,
        merged: false,
        number: 42,
        state: 'open',
      }
      export function readPullRequest() { return pull }
      export function readVerifiedCommit() { return { sha: ${JSON.stringify(SHA_A)}, verified: true } }
      export function repositoryName(dest) { return dest.owner + '/' + dest.repo }
      export function verifyAdmin() { return 'main' }
    `,
    'lock-path.mjs': `
      export function adminPushLockPath() { return '/tmp/lock' }
    `,
    'lock.mjs': `
      export function acquireAdminPushLock() { return { release() {} } }
    `,
    'logger.mjs': `
      export function getDefaultLogger() { return { log() {}, error() {} } }
    `,
    'paths.mjs': `
      export const REPO_ROOT = ${JSON.stringify(dir)}
    `,
    'push-git.mjs': `
      export function readAdminPushDestination() {
        return {
          host: 'github.com',
          owner: 'example-org',
          pushUrl: 'https://github.com/example-org/vowen.git',
          repo: 'vowen',
        }
      }
    `,
    'push-github.mjs': `
      const repo = {
        admin: true,
        branch: 'main',
        host: 'github.com',
        owner: 'example-org',
        properties: {},
        repo: 'vowen',
        visibility: 'public',
      }
      export function readAdminPushRepository() { return repo }
      export async function readAdminPushRepositoryAndRulesetList() {
        return { repository: repo, rulesetList: { body: '[]', headers: {}, status: 200 } }
      }
      export async function verifyAdminPushPullRequestRule() {}
    `,
    'push-tx.mjs': `
      export function assertRepositoryPolicy() { return false }
      export function repositoryMatchesDestination() { return true }
    `,
    'tx.mjs': `
      export function recoverAdminProtectionForDestination({ repository }) { return repository }
      export function runAdminMergeTransaction() {
        return {
          baseBranch: 'main',
          error: undefined,
          headSha: ${JSON.stringify(SHA_A)},
          mergeCommitSha: ${JSON.stringify(SHA_C)},
          mergeConfirmed: true,
          postMergeCi: { error: undefined, persisted: true, status: 'pending' },
          pr: 42,
          protectionsRestored: true,
          recoveryCleared: true,
          repository: 'example-org/vowen',
        }
      }
    `,
    'vowen-repos.mjs': `
      export function isVowenOwnerRepo() { return true }
    `,
  }

  for (const [name, content] of Object.entries(mockFiles)) {
    writeFileSync(path.join(dir, name), content)
  }

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const mapping = {
  '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'vowen-repos.mjs')).href)},
  '../../../ci/fix/delivery.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'ci-delivery.mjs')).href)},
  '../../../ci/workflow-source.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'ci-source.mjs')).href)},
  '../../../logger/default.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'logger.mjs')).href)},
  '../../../paths.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'paths.mjs')).href)},
  '../../../paths/github/admin/push/run.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'lock-path.mjs')).href)},
  '../push/git.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'push-git.mjs')).href)},
  '../push/github.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'push-github.mjs')).href)},
  '../push/lock.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'lock.mjs')).href)},
  '../push/transaction/run.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'push-tx.mjs')).href)},
  './github.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'github.mjs')).href)},
  './transaction/run.mts': ${JSON.stringify(pathToFileURL(path.join(dir, 'tx.mjs')).href)},
}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/github/admin/merge/run.mts') && mapping[specifier]) {
      return { shortCircuit: true, url: mapping[specifier] }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      SCRIPT_PATH,
      '--pr',
      '42',
      '--expected-source',
      SHA_A,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const payload = JSON.parse(cliRun.stdout.trim()) as {
    exitCode: number
    data: { mergeConfirmed: boolean; pr: number }
  }
  assert.equal(payload.exitCode, 0)
  assert.equal(payload.data.mergeConfirmed, true)
  assert.equal(payload.data.pr, 42)
})
