import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  deliveryTransportLabel,
  isDeliveryAncestor,
  markDeliveryQualityPending,
  readDeliveryRemote,
} from '../../../../../.vowen/scripts/git/commit/publish.mts'
import type { DeliveryRecord } from '../../../../../.vowen/scripts/git/commit/state.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)
const PUBLISH_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/git/commit/publish.mts',
)

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
  return result.stdout.trim()
}

function makeRecord(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: 'del-1',
    repoRoot: '/tmp/repo',
    commonDir: '/tmp/repo/.git',
    message: 'feat: test delivery',
    paths: ['a.txt'],
    initialHead: SHA_A,
    committedSha: SHA_B,
    verification: 'unknown',
    cleanup: 'pending',
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/test',
      route: 'admin',
    },
    phase: 'commit',
    timings: {},
    delivered: false,
    ...overrides,
  }
}

test('markDeliveryQualityPending validates SHA and records pending followup checks', () => {
  const record = makeRecord({ verification: 'passed' })
  assert.throws(
    () => markDeliveryQualityPending(record, 'short-sha'),
    /Invalid follow-up revision\./,
  )

  markDeliveryQualityPending(record, SHA_C)
  assert.equal(record.verification, 'unknown')
  assert.deepEqual(record.qualityFollowup, {
    sha: SHA_C,
    status: 'awaiting-delivery',
    trigger: 'push',
    checks: ['lint', 'types', 'tests'],
  })
})

test('deliveryTransportLabel distinguishes SSH and HTTPS URLs', () => {
  const sshUrl = 'git@github.com:owner/repo.git'
  assert.equal(deliveryTransportLabel(sshUrl, sshUrl), 'SSH')
  assert.equal(
    deliveryTransportLabel('https://github.com/owner/repo.git', sshUrl),
    'HTTPS',
  )
})

test('isDeliveryAncestor and readDeliveryRemote inspect real temp git repositories and remotes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-publish-git-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const work = path.join(dir, 'work')
  const remote = path.join(dir, 'remote.git')

  runGit(dir, ['init', '--bare', remote])
  runGit(dir, ['init', '-b', 'main', work])
  runGit(work, ['config', 'user.name', 'Test'])
  runGit(work, ['config', 'user.email', 'test@example.com'])
  runGit(work, ['config', 'commit.gpgsign', 'false'])

  writeFileSync(path.join(work, 'a.txt'), 'one\n')
  runGit(work, ['add', 'a.txt'])
  runGit(work, ['commit', '-m', 'c1'])
  const c1 = runGit(work, ['rev-parse', 'HEAD'])

  runGit(work, ['checkout', '-b', 'side'])
  writeFileSync(path.join(work, 'side.txt'), 'side\n')
  runGit(work, ['add', 'side.txt'])
  runGit(work, ['commit', '-m', 'side'])
  const side = runGit(work, ['rev-parse', 'HEAD'])

  runGit(work, ['checkout', 'main'])
  writeFileSync(path.join(work, 'a.txt'), 'two\n')
  runGit(work, ['add', 'a.txt'])
  runGit(work, ['commit', '-m', 'c2'])
  const c2 = runGit(work, ['rev-parse', 'HEAD'])

  assert.equal(isDeliveryAncestor(work, c1, c2), true)
  assert.equal(isDeliveryAncestor(work, side, c2), false)
  assert.throws(
    () => isDeliveryAncestor(work, 'd'.repeat(40), c2),
    /Delivery ancestry is unknown\./,
  )

  assert.equal(readDeliveryRemote(work, remote, 'refs/heads/main'), undefined)
  runGit(work, ['push', remote, 'main:refs/heads/main'])
  assert.equal(readDeliveryRemote(work, remote, 'refs/heads/main'), c2)
})

test('publishDelivery, publishAdminDelivery, and publishPrDelivery cover all admin and PR flows', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-publish-mock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    const mocks = () => globalThis.__pubMocks
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function spawn(cmd, args, opts) {
            return globalThis.__pubMocks.spawn(cmd, args, opts)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/git/exec.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function gitSync(args, opts) {
            return globalThis.__pubMocks.gitSync(args, opts)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/github/admin/push/git.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function parseAdminPushDestination(url) {
            return globalThis.__pubMocks.parseAdminPushDestination(url)
          }
          export function readAdminPushDestination(root) {
            return globalThis.__pubMocks.readAdminPushDestination(root)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/github/admin/push/run.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function runAdminPush(holderPath, opts) {
            return globalThis.__pubMocks.runAdminPush(holderPath, opts)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/git/worktree.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function listWorktrees(root) {
            return globalThis.__pubMocks.listWorktrees(root)
          }
        \`,
      }
    }
    if (url.endsWith('/packages/ai/catalog/skills/vowen/managing-worktrees/lib/land.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function executeLand(root, plan, opts) {
            return globalThis.__pubMocks.executeLand(root, plan, opts)
          }
          export async function finishLocalLand(root, branch, sha) {
            return globalThis.__pubMocks.finishLocalLand(root, branch, sha)
          }
          export async function planLand(root, commits) {
            return globalThis.__pubMocks.planLand(root, commits)
          }
          export async function validateLandCandidate(root, initialHead, committedSha) {
            return globalThis.__pubMocks.validateLandCandidate(root, initialHead, committedSha)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/git/commit/candidate.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function deliveryGit(root, args) {
            return globalThis.__pubMocks.deliveryGit(root, args)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/github/pr/run.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function ensureDeliveryPr(route, opts) {
            return globalThis.__pubMocks.ensureDeliveryPr(route, opts)
          }
          export async function resolveDeliveryPrRoute(opts) {
            return globalThis.__pubMocks.resolveDeliveryPrRoute(opts)
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/git/commit/state.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function writeDeliveryRecord(record) {
            globalThis.__pubMocks.writeDeliveryRecord(record)
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  writeFileSync(
    runnerPath,
    `import assert from 'node:assert/strict'
import {
  publishAdminDelivery,
  publishDelivery,
  publishPrDelivery,
  readDeliveryRemote,
} from ${JSON.stringify(PUBLISH_PATH)}

const SHA_1 = '1'.repeat(40)
const SHA_2 = '2'.repeat(40)
const SHA_3 = '3'.repeat(40)
const SHA_4 = '4'.repeat(40)

function makeRec(overrides = {}) {
  return {
    id: 'rec-1',
    repoRoot: '/tmp/repo',
    commonDir: '/tmp/repo/.git',
    message: 'feat: ship',
    paths: ['a.txt'],
    initialHead: SHA_1,
    committedSha: SHA_2,
    verification: 'unknown',
    cleanup: 'pending',
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/ship',
      route: 'admin',
    },
    phase: 'commit',
    timings: {},
    delivered: false,
    ...overrides,
  }
}

const writes = []
const calls = []
const mocks = {
  spawn: async () => ({ code: 0, stdout: '', stderr: '' }),
  gitSync: () => ({ status: 0, stdout: '', stderr: '' }),
  parseAdminPushDestination: () => ({ host: 'github.com', owner: 'owner', repo: 'repo' }),
  readAdminPushDestination: () => ({
    host: 'github.com',
    owner: 'owner',
    repo: 'repo',
    pushUrl: 'https://github.com/owner/repo.git',
  }),
  runAdminPush: async () => ({
    commitDelivered: 'delivered',
    protectionsRestored: true,
    pushAttempts: 1,
    timings: { lsRemote: 5 },
  }),
  listWorktrees: () => [{ branch: 'main', path: '/tmp/repo' }],
  executeLand: async (_root, _plan, opts) => {
    await opts.onPrepared({ baseSha: SHA_1, tip: SHA_3 })
    return SHA_3
  },
  finishLocalLand: async (root, branch, sha) => {
    calls.push(['finishLocalLand', root, branch, sha])
  },
  planLand: async () => ({ base: 'main' }),
  validateLandCandidate: async () => {},
  deliveryGit: () => '',
  ensureDeliveryPr: async () => ({
    number: 42,
    url: 'https://github.com/owner/repo/pull/42',
    headSha: SHA_2,
  }),
  resolveDeliveryPrRoute: async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/ship',
    route: 'pr',
  }),
  writeDeliveryRecord: rec => writes.push(JSON.parse(JSON.stringify(rec))),
}
globalThis.__pubMocks = mocks

// Missing committedSha guards
await assert.rejects(() => publishDelivery(makeRec({ committedSha: undefined })), /Delivery has no commit/)
await assert.rejects(() => publishAdminDelivery(makeRec({ committedSha: undefined })), /Delivery has no commit/)
await assert.rejects(() => publishPrDelivery(makeRec({ committedSha: undefined })), /Delivery has no commit/)

// Invalid remote receipt in readDeliveryRemote
mocks.deliveryGit = () => 'not-a-sha\\trefs/heads/feat/ship\\n'
assert.throws(
  () => readDeliveryRemote('/tmp/repo', 'origin', 'refs/heads/feat/ship'),
  /Remote delivery receipt is invalid/,
)
mocks.deliveryGit = () => SHA_2 + '\\trefs/heads/other\\n'
assert.throws(
  () => readDeliveryRemote('/tmp/repo', 'origin', 'refs/heads/feat/ship'),
  /Remote delivery receipt is invalid/,
)
mocks.deliveryGit = () => ''

// publishAdminDelivery with non-admin route returns early
assert.equal(await publishAdminDelivery(makeRec({ route: { ...makeRec().route, route: 'pr' } })), undefined)

// publishAdminDelivery invalid destination (null or mismatched headRepo)
mocks.parseAdminPushDestination = () => undefined
await assert.rejects(() => publishAdminDelivery(makeRec()), /Admin delivery destination is invalid/)
mocks.parseAdminPushDestination = () => ({ host: 'github.com', owner: 'owner', repo: 'repo' })
await assert.rejects(
  () => publishAdminDelivery(makeRec({ route: { ...makeRec().route, headRepo: 'fork/repo' } })),
  /Admin delivery destination is invalid/,
)

// No default-branch worktree
mocks.listWorktrees = () => [{ branch: 'other', path: '/tmp/other' }]
await assert.rejects(() => publishAdminDelivery(makeRec()), /Default checkout unavailable/)
mocks.listWorktrees = () => [{ branch: 'main', path: '/tmp/repo' }]

// planLand base mismatch
mocks.planLand = async () => ({ base: 'develop' })
await assert.rejects(() => publishAdminDelivery(makeRec()), /Landing branch differs/)
mocks.planLand = async () => ({ base: 'main' })

// Fresh admin delivery via publishDelivery
{
  const rec = makeRec()
  await publishDelivery(rec)
  assert.equal(rec.landedSha, SHA_3)
  assert.equal(rec.preparedLandingBase, SHA_1)
  assert.equal(rec.delivered, true)
  assert.equal(rec.protectionsRestored, true)
  assert.equal(rec.qualityFollowup?.status, 'pending')
  assert.equal(rec.timings['push:lsRemote'], 5)
}

// Resume admin delivery when landedSha set & not yet ancestor, base changed -> error
mocks.gitSync = () => ({ status: 1, stdout: '', stderr: '' })
mocks.deliveryGit = () => SHA_4 + '\\n'
await assert.rejects(
  () => publishAdminDelivery(makeRec({ landedSha: SHA_3, preparedLandingBase: SHA_1 })),
  /Landing base changed/,
)

// Resume admin delivery when base matches -> calls finishLocalLand
calls.length = 0
mocks.deliveryGit = () => SHA_1 + '\\n'
await publishAdminDelivery(makeRec({ landedSha: SHA_3, preparedLandingBase: SHA_1 }))
assert.deepEqual(calls, [['finishLocalLand', '/tmp/repo', 'main', SHA_3]])

// Resume admin delivery when already ancestor + runAdminPush fails with explicit error
mocks.gitSync = () => ({ status: 0, stdout: '', stderr: '' })
mocks.runAdminPush = async () => ({
  commitDelivered: 'unknown',
  protectionsRestored: true,
  pushAttempts: 2,
  timings: undefined,
  error: 'explicit push failure',
})
await assert.rejects(
  () => publishAdminDelivery(makeRec({ landedSha: SHA_3 })),
  /explicit push failure/,
)

// runAdminPush fails without explicit error (protectionsRestored false)
mocks.runAdminPush = async () => ({
  commitDelivered: 'delivered',
  protectionsRestored: false,
  pushAttempts: 1,
  timings: {},
})
await assert.rejects(
  () => publishAdminDelivery(makeRec({ landedSha: SHA_3 })),
  /Admin push requires recovery/,
)

// publishPrDelivery route guard
await assert.rejects(() => publishPrDelivery(makeRec()), /No writable delivery route/)

// publishDelivery PR route drift
const prRoute = {
  repo: 'owner/repo',
  defaultBranch: 'main',
  headRepo: 'owner/repo',
  sourceBranch: 'feat/ship',
  route: 'pr',
}
mocks.resolveDeliveryPrRoute = async () => ({ ...prRoute, defaultBranch: 'master' })
await assert.rejects(() => publishDelivery(makeRec({ route: prRoute })), /Delivery destination changed/)
mocks.resolveDeliveryPrRoute = async () => ({ ...prRoute })

// PR delivery when remote already equals committedSha -> ensureDeliveryPr headSha mismatch
mocks.deliveryGit = () => SHA_2 + '\\trefs/heads/feat/ship\\n'
mocks.ensureDeliveryPr = async () => ({ number: 10, url: 'https://github.com/owner/repo/pull/10', headSha: SHA_4 })
await assert.rejects(() => publishDelivery(makeRec({ route: prRoute })), /PR head moved after push/)

// PR delivery when remote already equals committedSha -> success
mocks.ensureDeliveryPr = async () => ({ number: 11, url: 'https://github.com/owner/repo/pull/11', headSha: SHA_2 })
{
  const rec = makeRec({ route: { ...prRoute } })
  await publishDelivery(rec)
  assert.equal(rec.delivered, true)
  assert.equal(rec.route.prNumber, 11)
  assert.equal(rec.url, 'https://github.com/owner/repo/pull/11')
}

// PR delivery when remote moved concurrently (not ancestor)
mocks.deliveryGit = () => SHA_4 + '\\trefs/heads/feat/ship\\n'
mocks.gitSync = () => ({ status: 1, stdout: '', stderr: '' })
await assert.rejects(() => publishPrDelivery(makeRec({ route: { ...prRoute } })), /PR head moved\\./)

// PR delivery when SSH fails with code 1 & empty stderr, HTTPS succeeds
let lsCalls = 0
mocks.deliveryGit = () => {
  lsCalls += 1
  return lsCalls === 1 ? '' : SHA_2 + '\\trefs/heads/feat/ship\\n'
}
let spawnUrls = []
mocks.spawn = async (_cmd, args) => {
  spawnUrls.push(args[2])
  if (args[2].startsWith('git@')) return { code: 1, stdout: '', stderr: '' }
  return { code: 0, stdout: '', stderr: '' }
}
{
  const rec = makeRec({ route: { ...prRoute } })
  await publishPrDelivery(rec)
  assert.equal(spawnUrls.length, 2)
  assert.equal(rec.delivered, true)
}

// PR delivery when SSH throws and HTTPS fails -> AggregateError
lsCalls = 0
mocks.deliveryGit = () => ''
mocks.spawn = async (_cmd, args) => {
  if (args[2].startsWith('git@')) throw new Error('ssh transport error')
  return { code: 128, stdout: '', stderr: 'https rejected' }
}
await assert.rejects(
  () => publishPrDelivery(makeRec({ route: { ...prRoute } })),
  err => {
    assert.ok(err instanceof AggregateError)
    assert.equal(err.errors.length, 2)
    assert.match(err.message, /Topic push is unconfirmed/)
    return true
  },
)

// PR delivery when push exits 0 on SSH, but remote still has wrong sha
lsCalls = 0
mocks.deliveryGit = () => {
  lsCalls += 1
  return lsCalls === 1 ? '' : SHA_4 + '\\trefs/heads/feat/ship\\n'
}
mocks.spawn = async () => ({ code: 0, stdout: '', stderr: '' })
await assert.rejects(
  () => publishPrDelivery(makeRec({ route: { ...prRoute } })),
  /Topic push is unconfirmed\\. Where: remote ref/,
)
`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', hookPath, runnerPath],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})
