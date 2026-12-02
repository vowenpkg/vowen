import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { DeliveryCandidate } from '../../../../../../.vowen/scripts/git/commit/candidate.mts'
import type { DeliveryRecord } from '../../../../../../.vowen/scripts/git/commit/state.mts'
import type {
  StagedCommitRequest,
  StagedCommitResult,
} from '../../../../../../.vowen/scripts/git/staged-commit.mts'
import type { DeliveryPrRoute } from '../../../../../../.vowen/scripts/github/pr/run.mts'

interface TransactionMockState {
  acquireAdminPushLock?:
    | ((lockPath: string) => { release: () => void })
    | undefined
  captureDeliveryCandidate?:
    | ((repoRoot: string, paths: readonly string[]) => DeliveryCandidate)
    | undefined
  commitPaths?:
    | ((
        repoDir: string,
        request: StagedCommitRequest,
      ) => Promise<StagedCommitResult>)
    | undefined
  deliveryGit?:
    | ((repoRoot: string, args: readonly string[]) => string)
    | undefined
  inspectLandedWorktree?:
    | ((
        config: Record<string, unknown>,
      ) => Promise<'landed' | 'unlanded' | 'unverified'>)
    | undefined
  isDeliveryAncestor?:
    | ((root: string, older: string, newer: string) => boolean)
    | undefined
  publishDelivery?: ((record: DeliveryRecord) => Promise<void>) | undefined
  readDeliveryDefaultSha?:
    | ((config: { route: DeliveryPrRoute }) => Promise<string>)
    | undefined
  readDeliveryRecord?: ((id: string) => DeliveryRecord) | undefined
  resolveDeliveryPrRoute?:
    | ((config: Record<string, unknown>) => Promise<DeliveryPrRoute>)
    | undefined
  writeDeliveryRecord?: ((record: DeliveryRecord) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.git.commit.transaction.test.mocks')
const mockState: TransactionMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'git/commit/transaction/run.mts'),
).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_BY_REAL_URL = new Map<string, string>([
  [scriptUrl('github/admin/push/lock.mts'), 'mock:tx-run-lock'],
  [scriptUrl('git/staged-commit.mts'), 'mock:tx-run-staged-commit'],
  [scriptUrl('git/commit/candidate.mts'), 'mock:tx-run-candidate'],
  [scriptUrl('github/pr/run.mts'), 'mock:tx-run-pr'],
  [scriptUrl('git/commit/publish.mts'), 'mock:tx-run-publish'],
  [scriptUrl('git/commit/state.mts'), 'mock:tx-run-state'],
  [scriptUrl('worktree/landed.mts'), 'mock:tx-run-landed'],
])

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:tx-run-lock',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export function acquireAdminPushLock(lockPath) {
  if (!state.acquireAdminPushLock) {
    throw new Error('Unexpected unmocked acquireAdminPushLock')
  }
  return state.acquireAdminPushLock(lockPath)
}
`,
  ],
  [
    'mock:tx-run-staged-commit',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export async function commitPaths(repoDir, request) {
  if (!state.commitPaths) {
    throw new Error('Unexpected unmocked commitPaths')
  }
  return state.commitPaths(repoDir, request)
}
`,
  ],
  [
    'mock:tx-run-candidate',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export function captureDeliveryCandidate(repoRoot, paths) {
  if (!state.captureDeliveryCandidate) {
    throw new Error('Unexpected unmocked captureDeliveryCandidate')
  }
  return state.captureDeliveryCandidate(repoRoot, paths)
}
export function deliveryGit(repoRoot, args) {
  if (!state.deliveryGit) {
    throw new Error('Unexpected unmocked deliveryGit: ' + args.join(' '))
  }
  return state.deliveryGit(repoRoot, args)
}
`,
  ],
  [
    'mock:tx-run-pr',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export async function readDeliveryDefaultSha(config) {
  if (!state.readDeliveryDefaultSha) {
    throw new Error('Unexpected unmocked readDeliveryDefaultSha')
  }
  return state.readDeliveryDefaultSha(config)
}
export async function resolveDeliveryPrRoute(config) {
  if (!state.resolveDeliveryPrRoute) {
    throw new Error('Unexpected unmocked resolveDeliveryPrRoute')
  }
  return state.resolveDeliveryPrRoute(config)
}
`,
  ],
  [
    'mock:tx-run-publish',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export function isDeliveryAncestor(root, older, newer) {
  if (!state.isDeliveryAncestor) {
    throw new Error('Unexpected unmocked isDeliveryAncestor')
  }
  return state.isDeliveryAncestor(root, older, newer)
}
export async function publishDelivery(record) {
  if (!state.publishDelivery) {
    throw new Error('Unexpected unmocked publishDelivery')
  }
  return state.publishDelivery(record)
}
`,
  ],
  [
    'mock:tx-run-state',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export function readDeliveryRecord(id) {
  if (!state.readDeliveryRecord) {
    throw new Error('Unexpected unmocked readDeliveryRecord')
  }
  return state.readDeliveryRecord(id)
}
export function writeDeliveryRecord(record) {
  if (state.writeDeliveryRecord) {
    state.writeDeliveryRecord(record)
  }
}
`,
  ],
  [
    'mock:tx-run-landed',
    `
const state = globalThis[Symbol.for('vowen.git.commit.transaction.test.mocks')]
export async function inspectLandedWorktree(config) {
  if (!state.inspectLandedWorktree) {
    throw new Error('Unexpected unmocked inspectLandedWorktree')
  }
  return state.inspectLandedWorktree(config)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = MOCK_BY_REAL_URL.get(resolved.url)
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const tx =
  await import('../../../../../../.vowen/scripts/git/commit/transaction/run.mts')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const TREE_1 = '1'.repeat(40)
const TREE_2 = '2'.repeat(40)
const VALID_ID = '11111111-1111-4111-8111-111111111111'

function makeDirs(t: test.TestContext): { root: string; commonDir: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tx-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const commonDir = path.join(dir, '.git')
  mkdirSync(commonDir)
  return { root: realpathSync(dir), commonDir: realpathSync(commonDir) }
}

function makeRecord(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: VALID_ID,
    repoRoot: '/tmp/repo',
    commonDir: '/tmp/repo/.git',
    message: 'feat(git): deliver change',
    paths: ['file.txt'],
    initialHead: SHA_A,
    candidate: TREE_1,
    verification: 'unknown',
    cleanup: 'pending',
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/topic',
      route: 'pr',
    },
    phase: 'captured',
    timings: {},
    delivered: false,
    ...overrides,
  }
}

test.beforeEach(() => {
  mockState.acquireAdminPushLock = undefined
  mockState.captureDeliveryCandidate = undefined
  mockState.commitPaths = undefined
  mockState.deliveryGit = undefined
  mockState.inspectLandedWorktree = undefined
  mockState.isDeliveryAncestor = undefined
  mockState.publishDelivery = undefined
  mockState.readDeliveryDefaultSha = undefined
  mockState.readDeliveryRecord = undefined
  mockState.resolveDeliveryPrRoute = undefined
  mockState.writeDeliveryRecord = undefined
})

test('validateDeliveryId and validateDeliveryMessage validate inputs', () => {
  tx.validateDeliveryId(VALID_ID)
  for (const badId of [
    'not-a-uuid',
    '11111111-1111-4111-8111-11111111111Z',
    '../etc',
  ]) {
    assert.throws(() => tx.validateDeliveryId(badId), /Invalid delivery ID/u)
  }

  tx.validateDeliveryMessage('feat(git/run-1): add coverage')
  tx.validateDeliveryMessage('fix!: breaking fix')
  for (const badMsg of [
    '',
    'Fix: upper',
    'no colon',
    'feat: bad\nline',
    ' feat: pad',
  ]) {
    assert.throws(
      () => tx.validateDeliveryMessage(badMsg),
      /Invalid delivery message/u,
    )
  }
})

test('readDeliveryIdentity matches commit fields and rejects mismatches', () => {
  const record = makeRecord()
  mockState.deliveryGit = () =>
    `${SHA_B}\0${TREE_1}\0${SHA_A}\0${record.message}\n`
  assert.deepEqual(tx.readDeliveryIdentity('/repo', record), {
    sha: SHA_B,
    tree: TREE_1,
  })

  mockState.deliveryGit = () => `bad\0${TREE_1}\0${SHA_A}\0${record.message}`
  assert.equal(tx.readDeliveryIdentity('/repo', record), undefined)

  mockState.deliveryGit = () =>
    `${SHA_B}\0${TREE_2}\0${SHA_A}\0${record.message}`
  assert.equal(tx.readDeliveryIdentity('/repo', record), undefined)

  mockState.deliveryGit = () =>
    `${SHA_B}\0${TREE_1}\0${SHA_C}\0${record.message}`
  assert.equal(tx.readDeliveryIdentity('/repo', record), undefined)

  mockState.deliveryGit = () => `${SHA_B}\0${TREE_1}\0${SHA_A}\0other`
  assert.equal(tx.readDeliveryIdentity('/repo', record), undefined)
})

test('commitDelivery recovers existing commit, handles commitPaths success/failure, and verifies identity', async () => {
  const written: DeliveryRecord[] = []
  mockState.writeDeliveryRecord = rec => written.push(structuredClone(rec))

  // 1. HEAD moved after capture, identity matches -> recovers committedSha/Tree
  let head = SHA_B
  let verifyCommitCalled = false
  mockState.deliveryGit = (_root, args) => {
    if (args[0] === 'rev-parse') {
      return `${head}\n`
    }
    if (args[0] === 'log') {
      return `${SHA_B}\0${TREE_1}\0${SHA_A}\0feat(git): deliver change\n`
    }
    if (args[0] === 'verify-commit') {
      verifyCommitCalled = true
      assert.equal(args[1], SHA_B)
      return ''
    }
    return ''
  }
  const recovered = makeRecord()
  await tx.commitDelivery(recovered, '/repo')
  assert.equal(recovered.committedSha, SHA_B)
  assert.equal(recovered.committedTree, TREE_1)
  assert.equal(verifyCommitCalled, true)
  assert.equal(written.length, 1)

  // 2. HEAD moved after capture, identity does NOT match -> throws
  mockState.deliveryGit = (_root, args) => {
    if (args[0] === 'rev-parse') {
      return `${SHA_B}\n`
    }
    return 'bad\0bad\0bad\0bad'
  }
  await assert.rejects(
    () => tx.commitDelivery(makeRecord(), '/repo'),
    /Source changed after capture\./u,
  )

  // 3. Normal commitPaths flow including verifyCandidate mismatch and match
  head = SHA_A
  mockState.deliveryGit = (_root, args) => {
    if (args[0] === 'rev-parse') {
      return `${head}\n`
    }
    if (args[0] === 'log') {
      return `${SHA_B}\0${TREE_1}\0${SHA_A}\0feat(git): deliver change\n`
    }
    return ''
  }
  mockState.captureDeliveryCandidate = () => ({
    head: SHA_A,
    tree: TREE_1,
    paths: ['file.txt'],
  })
  mockState.commitPaths = async (_root, req) => {
    req.verifyCandidate?.()
    head = SHA_B
    return {
      attempts: 1,
      committed: true,
      committedSha: SHA_B,
      committedTree: TREE_1,
      durationMs: 15,
      fixedPaths: [],
      timings: {
        candidate: 1,
        cleanup: 2,
        commitCommand: 3,
        identity: 4,
        lockWait: 5,
        staging: 6,
      },
      verification: 'unknown',
    }
  }
  const fresh = makeRecord()
  await tx.commitDelivery(fresh, '/repo')
  assert.equal(fresh.timings['commit'], 15)
  assert.equal(fresh.timings['commit:staging'], 6)
  assert.equal(fresh.committedSha, SHA_B)

  // 4. verifyCandidate detects changed candidate
  head = SHA_A
  mockState.captureDeliveryCandidate = () => ({
    head: SHA_A,
    tree: TREE_2,
    paths: ['file.txt'],
  })
  mockState.commitPaths = async (_root, req) => {
    req.verifyCandidate?.()
    throw new Error('unreachable')
  }
  await assert.rejects(
    () => tx.commitDelivery(makeRecord(), '/repo'),
    /Delivery candidate changed\./u,
  )

  // 5. commitPaths returns committed: false with and without reason
  mockState.commitPaths = async () => ({
    attempts: 1,
    committed: false,
    durationMs: 5,
    fixedPaths: [],
    reason: 'lint failed',
    timings: {
      candidate: 0,
      cleanup: 0,
      commitCommand: 0,
      identity: 0,
      lockWait: 0,
      staging: 0,
    },
    verification: 'unknown',
  })
  await assert.rejects(
    () => tx.commitDelivery(makeRecord(), '/repo'),
    /lint failed/u,
  )

  mockState.commitPaths = async () => ({
    attempts: 1,
    committed: true,
    committedSha: undefined,
    committedTree: undefined,
    durationMs: 5,
    fixedPaths: [],
    timings: {
      candidate: 0,
      cleanup: 0,
      commitCommand: 0,
      identity: 0,
      lockWait: 0,
      staging: 0,
    },
    verification: 'unknown',
  })
  await assert.rejects(
    () => tx.commitDelivery(makeRecord(), '/repo'),
    /Commit identity is unresolved\./u,
  )

  // 6. Post-commit verification failure when committedTree differs
  await assert.rejects(
    () =>
      tx.commitDelivery(
        makeRecord({ committedSha: SHA_B, committedTree: TREE_2 }),
        '/repo',
      ),
    /Delivery commit differs from the candidate\./u,
  )
})

test('runDelivery creates and delivers PR and admin routes, and handles creation errors', async t => {
  const { root, commonDir } = makeDirs(t)
  let released = 0
  mockState.acquireAdminPushLock = lockPath => {
    assert.ok(lockPath.startsWith(path.join(commonDir, 'vowen-delivery-')))
    return {
      release() {
        released += 1
      },
    }
  }

  let head = SHA_A
  let branch = 'feat/topic'
  let targetRefSha = SHA_A
  mockState.deliveryGit = (_root, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
      return `${root}\n`
    }
    if (args[0] === 'rev-parse' && args[2] === '--git-common-dir') {
      return `${commonDir}\n`
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      return `${targetRefSha}\n`
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return `${head}\n`
    }
    if (args[0] === 'branch') {
      return `${branch}\n`
    }
    if (args[0] === 'log') {
      return `${SHA_B}\0${TREE_1}\0${SHA_A}\0feat(git): deliver change\n`
    }
    return ''
  }

  // Missing message throws before record exists -> rethrows & releases lock
  await assert.rejects(
    () => tx.runDelivery({ repoRoot: root, paths: ['file.txt'] }),
    /Invalid delivery message/u,
  )
  assert.equal(released, 1)

  // Blocked route throws before record exists
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/topic',
    route: 'blocked',
  })
  await assert.rejects(
    () =>
      tx.runDelivery({
        repoRoot: root,
        paths: ['file.txt'],
        message: 'feat(git): deliver change',
      }),
    /Delivery requires a writable topic branch\./u,
  )

  // PR route without existing PR: checks default sha, fetch, ancestor check, commit & publish
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/topic',
    route: 'pr',
  })
  mockState.captureDeliveryCandidate = () => ({
    head: SHA_A,
    tree: TREE_1,
    paths: ['file.txt'],
  })
  mockState.readDeliveryDefaultSha = async () => SHA_C
  mockState.isDeliveryAncestor = () => false
  await assert.rejects(
    () =>
      tx.runDelivery({
        repoRoot: root,
        paths: ['file.txt'],
        message: 'feat(git): deliver change',
      }),
    /Source has unselected commits\. Where: new PR history\./u,
  )

  mockState.isDeliveryAncestor = () => true
  mockState.commitPaths = async (_r, req) => {
    req.verifyCandidate?.()
    head = SHA_B
    return {
      attempts: 1,
      committed: true,
      committedSha: SHA_B,
      committedTree: TREE_1,
      durationMs: 4,
      fixedPaths: [],
      timings: {
        candidate: 1,
        cleanup: 0,
        commitCommand: 1,
        identity: 1,
        lockWait: 0,
        staging: 1,
      },
      verification: 'unknown',
    }
  }
  mockState.publishDelivery = async rec => {
    rec.delivered = true
    rec.url = 'https://github.com/owner/repo/pull/7'
  }
  const prRes = await tx.runDelivery({
    repoRoot: root,
    paths: ['file.txt'],
    message: 'feat(git): deliver change',
  })
  assert.equal(prRes.phase, 'pr-delivered')
  assert.equal(prRes.delivered, true)
  assert.equal(typeof prRes.timings['lastAttempt'], 'number')

  // Existing PR with mismatched headSha throws
  head = SHA_A
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/topic',
    route: 'pr',
    prNumber: 7,
    pr: {
      number: 7,
      url: 'https://github.com/owner/repo/pull/7',
      headRepo: 'owner/repo',
      headRef: 'feat/topic',
      headSha: SHA_C,
      baseRepo: 'owner/repo',
      baseRef: 'main',
    },
  })
  await assert.rejects(
    () =>
      tx.runDelivery({
        repoRoot: root,
        paths: ['file.txt'],
        message: 'feat(git): deliver change',
      }),
    /PR head differs from the source parent\./u,
  )

  // Admin route: invalid targetSha, unlanded worktree, landed worktree, direct ancestor
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/topic',
    route: 'admin',
  })
  targetRefSha = 'not-a-sha'
  await assert.rejects(
    () =>
      tx.runDelivery({
        repoRoot: root,
        paths: ['file.txt'],
        message: 'feat(git): deliver change',
      }),
    /Delivery target is unavailable\./u,
  )

  targetRefSha = SHA_C
  mockState.isDeliveryAncestor = () => false
  mockState.inspectLandedWorktree = async () => 'unlanded'
  await assert.rejects(
    () =>
      tx.runDelivery({
        repoRoot: root,
        paths: ['file.txt'],
        message: 'feat(git): deliver change',
      }),
    /Source has unselected commits\. Where: source history\./u,
  )

  mockState.inspectLandedWorktree = async () => 'landed'
  head = SHA_A
  const adminRes = await tx.runDelivery({
    repoRoot: root,
    paths: ['file.txt'],
    message: 'feat(git): deliver change',
  })
  assert.equal(adminRes.phase, 'pushed-to-main')
  assert.equal(adminRes.delivered, true)
  branch = 'feat/topic'
})

test('runDelivery resume handles checkout mismatch, already delivered, branch mismatch, and recovery-required', async t => {
  const { root, commonDir } = makeDirs(t)
  mockState.acquireAdminPushLock = () => ({ release() {} })
  let branch = 'feat/topic'
  mockState.deliveryGit = (_root, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
      return `${root}\n`
    }
    if (args[0] === 'rev-parse' && args[2] === '--git-common-dir') {
      return `${commonDir}\n`
    }
    if (args[0] === 'branch') {
      return `${branch}\n`
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return `${SHA_B}\n`
    }
    if (args[0] === 'log') {
      return `${SHA_B}\0${TREE_1}\0${SHA_A}\0feat(git): deliver change\n`
    }
    return ''
  }

  // 1. Different checkout -> catch returns record with phase 'failed'
  mockState.readDeliveryRecord = () =>
    makeRecord({ repoRoot: '/other', commonDir })
  const wrongCheckout = await tx.runDelivery({
    repoRoot: root,
    paths: [],
    resumeId: VALID_ID,
  })
  assert.equal(wrongCheckout.phase, 'failed')
  assert.match(
    wrongCheckout.error ?? '',
    /Delivery belongs to a different checkout/u,
  )

  // 2. Already delivered with protections restored -> returns immediately
  const completedRecord = makeRecord({
    repoRoot: root,
    commonDir,
    delivered: true,
    protectionsRestored: true,
    phase: 'pushed-to-main',
  })
  mockState.readDeliveryRecord = () => completedRecord
  const shortCircuit = await tx.runDelivery({
    repoRoot: root,
    paths: [],
    resumeId: VALID_ID,
  })
  assert.equal(shortCircuit.phase, 'pushed-to-main')

  // 3. Branch changed -> phase 'failed'
  branch = 'other/branch'
  mockState.readDeliveryRecord = () => makeRecord({ repoRoot: root, commonDir })
  const wrongBranch = await tx.runDelivery({
    repoRoot: root,
    paths: [],
    resumeId: VALID_ID,
  })
  assert.equal(wrongBranch.phase, 'failed')
  assert.match(wrongBranch.error ?? '', /Delivery source branch changed/u)

  // 4. Delivered but protectionsRestored === false and publish throws -> 'recovery-required'
  branch = 'feat/topic'
  mockState.readDeliveryRecord = () =>
    makeRecord({
      repoRoot: root,
      commonDir,
      committedSha: SHA_B,
      committedTree: TREE_1,
      delivered: true,
      protectionsRestored: false,
      route: {
        repo: 'owner/repo',
        defaultBranch: 'main',
        headRepo: 'owner/repo',
        sourceBranch: 'feat/topic',
        route: 'admin',
      },
    })
  mockState.publishDelivery = async () => {
    throw new Error('restore failed')
  }
  const recovery = await tx.runDelivery({
    repoRoot: root,
    paths: [],
    resumeId: VALID_ID,
  })
  assert.equal(recovery.phase, 'recovery-required')
  assert.equal(recovery.error, 'restore failed')
})
