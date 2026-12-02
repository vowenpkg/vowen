import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  AdminPushTransactionInput,
  AdminPushTransactionOutcome,
  AdminPushTransactionPorts,
} from '../../../../../../.vowen/scripts/github/admin/push/transaction/run.mts'
import type { AdminPushTrackingRefresh } from '../../../../../../.vowen/scripts/github/admin/push/git.mts'
import type { AdminMergeRecoveryRecord } from '../../../../../../.vowen/scripts/state/db.mts'

const RUN_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/github/admin/push/run.mts',
    import.meta.url,
  ),
)

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

interface MockState {
  isVowenRepo: boolean
  destination: {
    host: string
    owner: string
    pushUrl: string
    repo: string
  }
  branch: string
  headSha: string
  accessInitial: { admin: boolean } | undefined
  accessRefresh: { admin: boolean } | undefined
  regularPushResult: { code: number; stderr: string; stdout: string }
  adminPushResult: { code: number; stderr: string; stdout: string }
  trackingResult: AdminPushTrackingRefresh
  mergeDeliveryResult:
    | { kind: 'delivered'; mergeSha: string }
    | { kind: 'not-delivered' }
    | { kind: 'ambiguous' }
  envValues: Record<string, string | undefined>
  logs: Array<{ level: string; message: string }>
  calls: {
    lockPaths: string[]
    lockReleased: number
    patchedProperties: Array<Record<string, string | null>>
    verifiedRulesetLists: unknown[]
    deletedRecoveries: string[]
    savedRecoveries: unknown[]
    followups: Array<{ record: unknown; mergeSha: string; options: unknown }>
    verifiedHeads: string[]
    regularPushConfigs: unknown[]
    adminPushConfigs: unknown[]
    trackingConfigs: unknown[]
    transactionInputs: AdminPushTransactionInput[]
  }
  transactionHandler: (
    input: AdminPushTransactionInput,
    ports: AdminPushTransactionPorts,
  ) => Promise<AdminPushTransactionOutcome>
}

const DEFAULT_DESTINATION = {
  host: 'github.com',
  owner: 'example-org',
  pushUrl: 'https://github.com/example-org/example-repo.git',
  repo: 'example-repo',
}

const DEFAULT_OUTCOME: AdminPushTransactionOutcome = {
  branch: 'main',
  commitDelivered: 'delivered',
  protectionsRestored: true,
  recoveredPreviousOperation: false,
  sourceSha: SHA_A,
}

const MOCK_KEY = Symbol.for('vowen.test.adminPushRunMocks')
const mockState: MockState = {
  isVowenRepo: true,
  destination: { ...DEFAULT_DESTINATION },
  branch: 'main',
  headSha: SHA_A,
  accessInitial: { admin: true },
  accessRefresh: { admin: false },
  regularPushResult: { code: 0, stderr: '', stdout: '' },
  adminPushResult: { code: 0, stderr: '', stdout: '' },
  trackingResult: { status: 'updated', ref: 'refs/remotes/origin/main' },
  mergeDeliveryResult: { kind: 'not-delivered' },
  envValues: {},
  logs: [],
  calls: {
    lockPaths: [],
    lockReleased: 0,
    patchedProperties: [],
    verifiedRulesetLists: [],
    deletedRecoveries: [],
    savedRecoveries: [],
    followups: [],
    verifiedHeads: [],
    regularPushConfigs: [],
    adminPushConfigs: [],
    trackingConfigs: [],
    transactionInputs: [],
  },
  transactionHandler: async () => ({ ...DEFAULT_OUTCOME }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function resetMockState(): void {
  mockState.isVowenRepo = true
  mockState.destination = { ...DEFAULT_DESTINATION }
  mockState.branch = 'main'
  mockState.headSha = SHA_A
  mockState.accessInitial = { admin: true }
  mockState.accessRefresh = { admin: false }
  mockState.regularPushResult = { code: 0, stderr: '', stdout: '' }
  mockState.adminPushResult = { code: 0, stderr: '', stdout: '' }
  mockState.trackingResult = {
    status: 'updated',
    ref: 'refs/remotes/origin/main',
  }
  mockState.mergeDeliveryResult = { kind: 'not-delivered' }
  mockState.envValues = {}
  mockState.logs = []
  mockState.calls = {
    lockPaths: [],
    lockReleased: 0,
    patchedProperties: [],
    verifiedRulesetLists: [],
    deletedRecoveries: [],
    savedRecoveries: [],
    followups: [],
    verifiedHeads: [],
    regularPushConfigs: [],
    adminPushConfigs: [],
    trackingConfigs: [],
    transactionInputs: [],
  }
  mockState.transactionHandler = async () => ({ ...DEFAULT_OUTCOME })
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:admin-push-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function getEnvValue(name) {
            return state.envValues[name]
          }
        `,
      }
    }
    if (url === 'mock:admin-push-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function getDefaultLogger() {
            return {
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:admin-push-db') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function deleteAdminPushRecovery(key) {
            state.calls.deletedRecoveries.push(key)
          }
          export function readAdminPushRecovery() {
            return undefined
          }
          export function writeAdminPushRecovery(record) {
            state.calls.savedRecoveries.push(record)
          }
        `,
      }
    }
    if (url === 'mock:admin-push-lock-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function adminPushLockPath(config) {
            return '/tmp/' + config.owner + '-' + config.repo + '.lock'
          }
        `,
      }
    }
    if (url === 'mock:admin-push-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = '/tmp/mock-vowen-root'
        `,
      }
    }
    if (url === 'mock:admin-push-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function acquireAdminPushLock(lockPath) {
            state.calls.lockPaths.push(lockPath)
            return {
              release() {
                state.calls.lockReleased += 1
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:admin-push-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          const repo = {
            admin: true,
            branch: 'main',
            host: 'github.com',
            owner: 'example-org',
            properties: {},
            repo: 'example-repo',
            visibility: 'private',
          }
          const rulesetList = { body: '[]', headers: {}, status: 200 }
          export function patchAdminPushProperties(_dest, properties) {
            state.calls.patchedProperties.push(properties)
          }
          export function readAdminPushRepository() {
            return repo
          }
          export async function readAdminPushRepositoryAndRulesetList() {
            return { repository: repo, rulesetList }
          }
          export async function verifyAdminPushPullRequestRule(_dest, options) {
            state.calls.verifiedRulesetLists.push(options?.prefetchedList)
          }
        `,
      }
    }
    if (url === 'mock:admin-push-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function pushAdminBranch(config) {
            state.calls.adminPushConfigs.push(config)
            return state.adminPushResult
          }
          export function pushRegularBranch(config) {
            state.calls.regularPushConfigs.push(config)
            return state.regularPushResult
          }
          export function readAdminPushBranch() {
            return state.branch
          }
          export function readAdminPushDestination() {
            return state.destination
          }
          export function readAdminPushHead() {
            return state.headSha
          }
          export function readAdminPushRemoteSha() {
            return 'd'.repeat(40)
          }
          export async function readAdminPushRemoteShaAsync() {
            return 'e'.repeat(40)
          }
          export async function refreshAdminPushTrackingRef(config) {
            state.calls.trackingConfigs.push(config)
            return state.trackingResult
          }
          export function verifyAdminPushHead(_repoRoot, sourceSha) {
            state.calls.verifiedHeads.push(sourceSha)
          }
        `,
      }
    }
    if (url === 'mock:admin-push-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function readRepositoryAdminAccess(config) {
            return config.refresh ? state.accessRefresh : state.accessInitial
          }
        `,
      }
    }
    if (url === 'mock:admin-push-transaction') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export class AdminPushPermissionError extends Error {
            constructor(owner, repo) {
              super('not admin: ' + owner + '/' + repo)
              this.name = 'AdminPushPermissionError'
            }
          }
          export function runAdminPushTransaction(input, ports) {
            state.calls.transactionInputs.push(input)
            return state.transactionHandler(input, ports)
          }
        `,
      }
    }
    if (url === 'mock:admin-push-merge-github') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function resolveAdminMergeDelivery() {
            return state.mergeDeliveryResult
          }
        `,
      }
    }
    if (url === 'mock:admin-push-merge-followup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function recordAdminMergeFollowup(record, mergeSha, options) {
            state.calls.followups.push({ record, mergeSha, options })
          }
        `,
      }
    }
    if (url === 'mock:admin-push-vowen-repos') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushRunMocks')]
          export function isVowenOwnerRepo() {
            return state.isVowenRepo
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/admin/push/run.mts')
    ) {
      const mapping: Record<string, string> = {
        '../../../paths/runtime.mts': 'mock:admin-push-runtime',
        '../../../logger/default.mts': 'mock:admin-push-logger',
        '../../../state/db.mts': 'mock:admin-push-db',
        '../../../paths/github/admin/push/run.mts': 'mock:admin-push-lock-path',
        '../../../paths.mts': 'mock:admin-push-paths',
        './lock.mts': 'mock:admin-push-lock',
        './github.mts': 'mock:admin-push-github',
        './git.mts': 'mock:admin-push-git',
        '../access.mts': 'mock:admin-push-access',
        './transaction/run.mts': 'mock:admin-push-transaction',
        '../merge/github.mts': 'mock:admin-push-merge-github',
        '../merge/followup.mts': 'mock:admin-push-merge-followup',
        '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts':
          'mock:admin-push-vowen-repos',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, main, parseAdminPushArgv, runAdminPush } =
  await import('../../../../../../.vowen/scripts/github/admin/push/run.mts')
const { AdminPushPermissionError } = await import('mock:admin-push-transaction')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('SCRIPT_META describes the admin push command', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /signed branch/)
  assert.match(SCRIPT_META.help, /Usage: pnpm run github:admin:push/)
})

test('parseAdminPushArgv parses valid options and rejects invalid or duplicate options', () => {
  assert.deepEqual(parseAdminPushArgv([], '/default/root'), {
    json: false,
    repoRoot: '/default/root',
  })

  assert.deepEqual(
    parseAdminPushArgv(
      [
        '--json',
        '--repo-root',
        'sub/repo',
        '--expected-source',
        SHA_A.toUpperCase(),
        '--force-with-lease',
        SHA_B.toUpperCase(),
      ],
      '/default/root',
    ),
    {
      json: true,
      repoRoot: path.resolve('/default/root', 'sub/repo'),
      expectedSource: SHA_A,
      expectedRemoteSha: SHA_B,
    },
  )

  assert.throws(
    () => parseAdminPushArgv(['--repo-root'], '/default/root'),
    /Missing --repo-root value/,
  )
  assert.throws(
    () => parseAdminPushArgv(['--repo-root', '--json'], '/default/root'),
    /Missing --repo-root value/,
  )
  assert.throws(
    () => parseAdminPushArgv(['--expected-source', 'abc'], '/default/root'),
    /Invalid expected source commit/,
  )
  assert.throws(
    () =>
      parseAdminPushArgv(
        ['--expected-source', SHA_A, '--expected-source', SHA_B],
        '/default/root',
      ),
    /Duplicate --expected-source option/,
  )
  assert.throws(
    () => parseAdminPushArgv(['--force-with-lease', 'bad'], '/default/root'),
    /Invalid expected remote commit/,
  )
  assert.throws(
    () =>
      parseAdminPushArgv(
        [
          '--expected-source',
          SHA_A,
          '--force-with-lease',
          SHA_B,
          '--force-with-lease',
          SHA_C,
        ],
        '/default/root',
      ),
    /Duplicate --force-with-lease option/,
  )
  assert.throws(
    () => parseAdminPushArgv(['--force-with-lease', SHA_B], '/default/root'),
    /--force-with-lease requires --expected-source/,
  )
  assert.throws(
    () => parseAdminPushArgv(['--unknown'], '/default/root'),
    /Unknown admin push option/,
  )
})

test('runAdminPush rejects non-vowen repositories', async () => {
  resetMockState()
  mockState.isVowenRepo = false
  await assert.rejects(
    () => runAdminPush('/tmp/other-repo'),
    /Admin push is limited to vowen repositories/,
  )
})

test('runAdminPush falls back to regular git push when non-admin or access is unknown', async () => {
  resetMockState()
  mockState.accessInitial = { admin: false }
  const delivered = await runAdminPush('/tmp/repo-a')
  assert.equal(delivered.deliveryPath, 'regular')
  assert.equal(delivered.commitDelivered, 'delivered')
  assert.equal(delivered.protectionsRestored, true)
  assert.equal(delivered.pushAttempts, 1)
  assert.deepEqual(delivered.trackingRefRefresh, {
    status: 'updated',
    ref: 'refs/remotes/origin/main',
  })
  assert.match(mockState.logs[0]?.message ?? '', /not an administrator/)

  resetMockState()
  mockState.accessInitial = undefined
  mockState.regularPushResult = { code: 2, stderr: '', stdout: '' }
  const failedNoStderr = await runAdminPush('/tmp/repo-b', {
    expectedSource: SHA_A.toUpperCase(),
    expectedRemoteSha: SHA_B,
  })
  assert.equal(failedNoStderr.commitDelivered, 'unknown')
  assert.equal(failedNoStderr.error, 'git push exited 2')
  assert.deepEqual(failedNoStderr.trackingRefRefresh, {
    status: 'skipped',
    reason: 'delivery-unconfirmed',
  })
  assert.match(mockState.logs[0]?.message ?? '', /admin access is unknown/)

  resetMockState()
  mockState.accessInitial = { admin: false }
  mockState.regularPushResult = {
    code: 1,
    stderr: '  rejected  \n',
    stdout: '',
  }
  const failedWithStderr = await runAdminPush('/tmp/repo-c')
  assert.equal(failedWithStderr.error, 'rejected')

  resetMockState()
  mockState.accessInitial = { admin: false }
  mockState.headSha = SHA_B
  await assert.rejects(
    () => runAdminPush('/tmp/repo-d', { expectedSource: SHA_A }),
    /The checkout commit changed before the regular push/,
  )
})

test('runAdminPush wires all transaction ports, timings, and tracking refresh', async () => {
  resetMockState()
  mockState.envValues['VOWEN_CUSTOM_PROPERTY_EXEMPTION_APPROVAL'] =
    'Allow custom-property exemption bypass'

  const mergeRecord = {
    operationId: 'merge-1',
    host: 'github.com',
    owner: 'example-org',
    repo: 'example-repo',
    pr: 12,
    baseBranch: 'main',
    phase: 'merged',
    startedAt: 1,
    propertiesBefore: {},
  } as unknown as AdminMergeRecoveryRecord

  mockState.transactionHandler = async (_input, ports) => {
    const lock = ports.acquireLock()
    lock.release()
    assert.equal(ports.readHead(), SHA_A)
    assert.equal(ports.readBranch(), 'main')
    const prepared = await ports.prepareRepository()
    assert.equal(ports.readRepository(), prepared)
    await ports.verifyPullRequestProtection(prepared)
    await ports.verifyPullRequestProtection(prepared)
    assert.equal(
      await ports.readPreparationRemoteSha(DEFAULT_DESTINATION, 'main'),
      'e'.repeat(40),
    )
    assert.equal(
      ports.readRemoteSha(DEFAULT_DESTINATION, 'main'),
      'd'.repeat(40),
    )
    ports.verifyPushHead(SHA_A)
    ports.patchProperties({ 'temporarily-doesnt-touch-customers': 'true' })
    ports.push({
      branch: 'main',
      destination: DEFAULT_DESTINATION,
      expectedRemoteSha: SHA_B,
      forceWithLease: true,
      repoRoot: '/tmp/repo',
      sourceSha: SHA_A,
    })
    assert.equal(typeof ports.newOperationId(), 'string')
    assert.equal(ports.readRecovery('k1'), undefined)
    ports.saveRecovery({
      operationId: 'op-1',
    } as Parameters<AdminPushTransactionPorts['saveRecovery']>[0])
    ports.deleteRecovery('k1')

    mockState.mergeDeliveryResult = { kind: 'delivered', mergeSha: SHA_C }
    assert.deepEqual(ports.resolveMergeDelivery?.(mergeRecord), {
      outcome: 'delivered',
      mergeSha: SHA_C,
    })
    mockState.mergeDeliveryResult = { kind: 'not-delivered' }
    assert.deepEqual(ports.resolveMergeDelivery?.(mergeRecord), {
      outcome: 'not-delivered',
    })
    mockState.mergeDeliveryResult = { kind: 'ambiguous' }
    assert.deepEqual(ports.resolveMergeDelivery?.(mergeRecord), {
      outcome: 'unknown',
    })
    ports.persistMergeFollowup?.(mergeRecord, SHA_C)

    return {
      branch: 'main',
      commitDelivered: 'delivered',
      protectionsRestored: true,
      recoveredPreviousOperation: false,
      sourceSha: SHA_A,
    }
  }

  const result = await runAdminPush('/tmp/repo-admin', {
    expectedSource: SHA_A,
    expectedRemoteSha: SHA_B,
  })

  assert.equal(result.deliveryPath, 'admin')
  assert.equal(result.commitDelivered, 'delivered')
  assert.equal(result.pushAttempts, 1)
  assert.equal(
    mockState.calls.lockPaths[0],
    '/tmp/example-org-example-repo.lock',
  )
  assert.equal(mockState.calls.lockReleased, 1)
  assert.equal(mockState.calls.verifiedRulesetLists.length, 2)
  assert.deepEqual(mockState.calls.verifiedRulesetLists[0], {
    body: '[]',
    headers: {},
    status: 200,
  })
  assert.equal(mockState.calls.verifiedRulesetLists[1], undefined)
  assert.equal(mockState.calls.followups.length, 1)
  assert.equal(
    mockState.calls.transactionInputs[0]?.customPropertyExemptionApproval,
    'Allow custom-property exemption bypass',
  )
  assert.equal(typeof result.timings['tracking'], 'number')
  assert.equal(mockState.calls.trackingConfigs.length, 1)

  resetMockState()
  mockState.transactionHandler = async () => ({
    branch: 'main',
    commitDelivered: 'not-delivered',
    protectionsRestored: false,
    recoveredPreviousOperation: false,
    sourceSha: SHA_A,
    error: 'push failed',
  })
  const unconfirmed = await runAdminPush('/tmp/repo-admin')
  assert.deepEqual(unconfirmed.trackingRefRefresh, {
    status: 'skipped',
    reason: 'delivery-unconfirmed',
  })
  assert.equal(mockState.calls.trackingConfigs.length, 0)
})

test('runAdminPush handles permission errors by rethrowing or falling back to regular push', async () => {
  resetMockState()
  mockState.transactionHandler = async () => {
    throw new Error('unexpected error')
  }
  await assert.rejects(() => runAdminPush('/tmp/repo'), /unexpected error/)

  resetMockState()
  mockState.accessRefresh = { admin: true }
  mockState.transactionHandler = async () => {
    throw new AdminPushPermissionError('example-org', 'example-repo')
  }
  await assert.rejects(
    () => runAdminPush('/tmp/repo'),
    /not admin: example-org\/example-repo/,
  )

  resetMockState()
  mockState.accessRefresh = { admin: false }
  mockState.transactionHandler = async () => {
    throw new AdminPushPermissionError('example-org', 'example-repo')
  }
  const revokedFallback = await runAdminPush('/tmp/repo')
  assert.equal(revokedFallback.deliveryPath, 'regular')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /administrator access was revoked/,
  )

  resetMockState()
  mockState.accessRefresh = undefined
  mockState.transactionHandler = async () => {
    throw new AdminPushPermissionError('example-org', 'example-repo')
  }
  const unknownFallback = await runAdminPush('/tmp/repo')
  assert.equal(unknownFallback.deliveryPath, 'regular')
  assert.match(mockState.logs[0]?.message ?? '', /admin access is unknown/)
})

test('main formats regular, admin, recovery-pending, and --json outputs', async () => {
  const originalArgv = process.argv
  try {
    resetMockState()
    process.argv = ['node', RUN_SCRIPT_PATH]
    const adminOk = await main()
    assert.equal(adminOk.exitCode, 0)
    assert.equal('error' in adminOk, false)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Commit delivered; protections restored; branch main/,
    )

    resetMockState()
    mockState.transactionHandler = async () => ({
      branch: 'main',
      commitDelivered: 'delivered',
      protectionsRestored: false,
      recoveredPreviousOperation: false,
      sourceSha: SHA_A,
      error: 'restore failed',
    })
    process.argv = ['node', RUN_SCRIPT_PATH]
    const adminPending = await main()
    assert.equal(adminPending.exitCode, 1)
    assert.equal(adminPending.error, 'restore failed')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Commit delivered; protections recovery pending; branch main/,
    )

    resetMockState()
    mockState.accessInitial = { admin: false }
    process.argv = ['node', RUN_SCRIPT_PATH]
    const regularOk = await main()
    assert.equal(regularOk.exitCode, 0)
    assert.match(
      mockState.logs[1]?.message ?? '',
      /Regular Git push delivered; settings unchanged; branch main/,
    )

    resetMockState()
    mockState.accessInitial = { admin: false }
    mockState.regularPushResult = { code: 1, stderr: 'denied', stdout: '' }
    process.argv = ['node', RUN_SCRIPT_PATH, '--json']
    const regularJsonFail = await main()
    assert.equal(regularJsonFail.exitCode, 1)
    assert.equal(regularJsonFail.error, 'denied')
    assert.equal(
      mockState.logs.some(entry => entry.level === 'log'),
      false,
    )
  } finally {
    process.argv = originalArgv
  }
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-admin-push-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeResult = nodeSpawnSync(
    process.execPath,
    [RUN_SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /signed branch/)

  const helpResult = nodeSpawnSync(
    process.execPath,
    [RUN_SCRIPT_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(helpResult.stdout, /Usage: pnpm run github:admin:push/)

  const stubModule = path.join(dir, 'stub.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    stubModule,
    `export const REPO_ROOT = ${JSON.stringify(dir)}
export function getEnvValue() { return undefined }
export function getDefaultLogger() {
  return { log() {}, warn() {}, error() {} }
}
export function deleteAdminPushRecovery() {}
export function readAdminPushRecovery() { return undefined }
export function writeAdminPushRecovery() {}
export function adminPushLockPath() { return ${JSON.stringify(path.join(dir, 'push.lock'))} }
export function acquireAdminPushLock() { return { release() {} } }
export function patchAdminPushProperties() {}
export function readAdminPushRepository() {
  return { admin: true, branch: 'main', host: 'github.com', owner: 'example-org', properties: {}, repo: 'example-repo', visibility: 'private' }
}
export async function readAdminPushRepositoryAndRulesetList() {
  return { repository: readAdminPushRepository(), rulesetList: { body: '[]', headers: {}, status: 200 } }
}
export async function verifyAdminPushPullRequestRule() {}
export function pushAdminBranch() { return { code: 0, stderr: '', stdout: '' } }
export function pushRegularBranch() { return { code: 0, stderr: '', stdout: '' } }
export function readAdminPushBranch() { return 'main' }
export function readAdminPushDestination() {
  return { host: 'github.com', owner: 'example-org', pushUrl: 'https://github.com/example-org/example-repo.git', repo: 'example-repo' }
}
export function readAdminPushHead() { return ${JSON.stringify(SHA_A)} }
export function readAdminPushRemoteSha() { return ${JSON.stringify(SHA_A)} }
export async function readAdminPushRemoteShaAsync() { return ${JSON.stringify(SHA_A)} }
export async function refreshAdminPushTrackingRef() { return { status: 'current', ref: 'refs/remotes/origin/main' } }
export function verifyAdminPushHead() {}
export function readRepositoryAdminAccess() { return { admin: true } }
export class AdminPushPermissionError extends Error {}
export async function runAdminPushTransaction() {
  return {
    branch: 'main',
    commitDelivered: 'delivered',
    protectionsRestored: true,
    recoveredPreviousOperation: false,
    sourceSha: ${JSON.stringify(SHA_A)},
  }
}
export function resolveAdminMergeDelivery() { return { kind: 'not-delivered' } }
export function recordAdminMergeFollowup() {}
export function isVowenOwnerRepo() { return true }
`,
  )

  const stubUrl = pathToFileURL(stubModule).href
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const stubUrl = ${JSON.stringify(stubUrl)}
const mocked = new Set([
  '../../../paths/runtime.mts',
  '../../../logger/default.mts',
  '../../../state/db.mts',
  '../../../paths/github/admin/push/run.mts',
  '../../../paths.mts',
  './lock.mts',
  './github.mts',
  './git.mts',
  '../access.mts',
  './transaction/run.mts',
  '../merge/github.mts',
  '../merge/followup.mts',
  '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts',
])
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/github/admin/push/run.mts') && mocked.has(specifier)) {
      return { shortCircuit: true, url: stubUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preload, RUN_SCRIPT_PATH, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const parsed = JSON.parse(cliRun.stdout) as {
    exitCode: number
    data: { deliveryPath: string; commitDelivered: string }
  }
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.data.deliveryPath, 'admin')
  assert.equal(parsed.data.commitDelivered, 'delivered')
})
