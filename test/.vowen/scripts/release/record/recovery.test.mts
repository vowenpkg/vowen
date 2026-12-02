import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ReleaseLedgerInitializationReceipt } from '../../../../../.vowen/scripts/release/record/genesis.mts'
import type { GithubResponse } from '../../../../../.vowen/scripts/release/record/github-request.mts'
import { EMPTY_GIT_TREE_SHA } from '../../../../../.vowen/scripts/release/record/genesis-validation.mts'
import { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from '../../../../../.vowen/scripts/release/record/genesis-contract.mts'
import {
  LEGACY_LEDGER_PACK,
  LEGACY_LEDGER_SOURCE_SHA256,
} from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'
import type { LedgerRecoveryEvidence } from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'

const REPOSITORY = 'Vowen/vowen'
const REPOSITORY_ID = 101
const RULESET_ID = 202
const VERSION_ID = 303
const FAILED_SUITE_ID = 404
const ACTOR_ID = 505
const ZERO_SHA = '0'.repeat(40)
const FAILED_SHA = 'a'.repeat(40)
const CANDIDATE_SHA = 'd'.repeat(40)
const LOG_SHA256 = 'c'.repeat(64)

interface RecoveryMockState {
  createdGenesisSha: string
  createGenesisCalls: Array<{ repository: string; options: unknown }>
  createGenesisImpl?: (repository: string, options: unknown) => Promise<string>
  pushGenesisCalls: Array<{
    repository: string
    sha: string
    destination: string
    options: unknown
  }>
  pushGenesisImpl?: (
    repository: string,
    sha: string,
    destination: string,
    options: unknown,
  ) => Promise<void>
  readReceiptImpl: (
    repository: string,
    repositoryPath: string,
  ) => ReleaseLedgerInitializationReceipt | undefined
  releaseRecordRequestCalls: Array<{ endpoint: string; options: unknown }>
  releaseRecordRequestImpl: (
    endpoint: string,
    options?: unknown,
  ) => Promise<GithubResponse>
  resolveRepositoryImpl: () => Promise<string>
  rootPath: string
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  verifyLocalGenesisCalls: Array<{
    repository: string
    sha: string
    repositoryPath: string
  }>
  writeReceiptCalls: Array<{
    receipt: ReleaseLedgerInitializationReceipt
    repositoryPath: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.releaseRecoveryMocks')
const mockState: RecoveryMockState = {
  createdGenesisSha: CANDIDATE_SHA,
  createGenesisCalls: [],
  pushGenesisCalls: [],
  readReceiptImpl: () => undefined,
  releaseRecordRequestCalls: [],
  releaseRecordRequestImpl: async () => ({ status: 404, data: {} }),
  resolveRepositoryImpl: async () => REPOSITORY,
  rootPath: '/tmp/vowen-recovery-root',
  runCaptureImpl: async () => ({
    code: 0,
    stdout: `git@github.com:${REPOSITORY}.git\n`,
    stderr: '',
  }),
  verifyLocalGenesisCalls: [],
  writeReceiptCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:recovery-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecoveryMocks')]
          export const rootPath = state.rootPath
          export function runCapture(cmd, args, cwd) {
            return state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:recovery-genesis') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecoveryMocks')]
          export function createReleaseLedgerGenesis(repository, options) {
            state.createGenesisCalls.push({ repository, options })
            if (state.createGenesisImpl) {
              return state.createGenesisImpl(repository, options)
            }
            return Promise.resolve(state.createdGenesisSha)
          }
          export function pushReleaseLedgerGenesis(repository, sha, destination, options) {
            state.pushGenesisCalls.push({ repository, sha, destination, options })
            if (state.pushGenesisImpl) {
              return state.pushGenesisImpl(repository, sha, destination, options)
            }
            return Promise.resolve()
          }
          export function readInitializationReceipt(repository, repositoryPath) {
            return state.readReceiptImpl(repository, repositoryPath)
          }
          export function verifyLocalGenesis(repository, sha, repositoryPath) {
            state.verifyLocalGenesisCalls.push({ repository, sha, repositoryPath })
            return Promise.resolve()
          }
          export function writeInitializationReceipt(receipt, repositoryPath) {
            state.writeReceiptCalls.push({ receipt, repositoryPath })
          }
        `,
      }
    }
    if (url === 'mock:recovery-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecoveryMocks')]
          export function releaseRecordRequest(endpoint, options) {
            state.releaseRecordRequestCalls.push({ endpoint, options })
            return state.releaseRecordRequestImpl(endpoint, options)
          }
          export function resolveReleaseRecordRepository() {
            return state.resolveRepositoryImpl()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/record/recovery.mts')
    ) {
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:recovery-shared' }
      }
      if (specifier === './genesis.mts') {
        return { shortCircuit: true, url: 'mock:recovery-genesis' }
      }
      if (specifier === './github-request.mts') {
        return { shortCircuit: true, url: 'mock:recovery-github-request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const recovery =
  await import('../../../../../.vowen/scripts/release/record/recovery.mts')

test.after(() => {
  hooks.deregister()
})

function resetMockState(): void {
  mockState.createdGenesisSha = CANDIDATE_SHA
  mockState.createGenesisCalls = []
  mockState.createGenesisImpl = undefined
  mockState.pushGenesisCalls = []
  mockState.pushGenesisImpl = undefined
  mockState.readReceiptImpl = () => undefined
  mockState.releaseRecordRequestCalls = []
  mockState.releaseRecordRequestImpl = async () => ({ status: 404, data: {} })
  mockState.resolveRepositoryImpl = async () => REPOSITORY
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: `git@github.com:${REPOSITORY}.git\n`,
    stderr: '',
  })
  mockState.verifyLocalGenesisCalls = []
  mockState.writeReceiptCalls = []
}

function makeTimestamps() {
  const base = Date.now() - 120_000
  return {
    createdAt: new Date(base).toISOString(),
    updatedAt: new Date(base + 5000).toISOString(),
    pushedAt: new Date(base + 10_000).toISOString(),
  }
}

function makeValidLog(repository = REPOSITORY): string {
  const payload = JSON.stringify({
    ok: false,
    exitCode: 1,
    error: `Release record API refused POST repos/${repository}/git/refs (HTTP 422). No registry mutation is authorized; reconcile the record and retry.`,
  })
  return [
    '$ node .vowen/scripts/npm/publish/run.mts --json',
    'remote npm publish — dist-tag latest',
    'gh: Not Found (HTTP 404)',
    'gh: Not Found (HTTP 404)',
    'gh: Reference update failed (HTTP 422)',
    'gh: Not Found (HTTP 404)',
    payload,
    '[ELIFECYCLE] Command failed with exit code 1.',
  ].join('\n')
}

function makeFixtures(timestamps = makeTimestamps()) {
  const ruleset = {
    id: RULESET_ID,
    name: 'vowen-release-ledger',
    target: 'branch',
    source_type: 'Repository',
    source: REPOSITORY,
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: ['refs/heads/vowen-release-ledger'],
        exclude: [],
      },
    },
    bypass_actors: [],
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'required_linear_history' },
    ],
    created_at: timestamps.createdAt,
    updated_at: timestamps.updatedAt,
  }
  const versionSummary = {
    version_id: VERSION_ID,
    updated_at: timestamps.updatedAt,
    actor: { id: ACTOR_ID, type: 'User' },
  }
  const version = {
    ...versionSummary,
    state: ruleset,
  }
  const failedSuite = {
    id: FAILED_SUITE_ID,
    repository_id: REPOSITORY_ID,
    ref: 'refs/heads/vowen-release-ledger',
    result: 'fail',
    before_sha: ZERO_SHA,
    after_sha: FAILED_SHA,
    pushed_at: timestamps.pushedAt,
    actor_id: ACTOR_ID,
    rule_evaluations: [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
    ],
  }
  const commit = {
    sha: CANDIDATE_SHA,
    verification: { verified: true },
    message: `${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${REPOSITORY.toLowerCase()}`,
    parents: [],
    tree: { sha: EMPTY_GIT_TREE_SHA },
  }
  return { ruleset, versionSummary, version, failedSuite, commit }
}

function makeEvidence(
  timestamps = makeTimestamps(),
  logSha256 = LOG_SHA256,
): LedgerRecoveryEvidence {
  return {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    rulesetId: RULESET_ID,
    rulesetVersionId: VERSION_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failedSha: FAILED_SHA,
    failedAt: timestamps.pushedAt,
    rulesetCreatedAt: timestamps.createdAt,
    sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
    sourcePack: LEGACY_LEDGER_PACK,
    logSha256,
  }
}

function makeReceipt(
  evidence: LedgerRecoveryEvidence,
  overrides: Partial<ReleaseLedgerInitializationReceipt> = {},
): ReleaseLedgerInitializationReceipt {
  return {
    repository: REPOSITORY.toLowerCase(),
    ref: 'refs/heads/vowen-release-ledger',
    sha: CANDIDATE_SHA,
    state: 'pending',
    createdAt: evidence.rulesetCreatedAt,
    freshSetup: false,
    recovery: {
      recordedAt: new Date().toISOString(),
      evidence,
    },
    ...overrides,
  }
}

function createApiRouter(
  fixtures: ReturnType<typeof makeFixtures>,
  overrides: Record<
    string,
    GithubResponse | (() => GithubResponse | Promise<GithubResponse>)
  > = {},
): (endpoint: string) => Promise<GithubResponse> {
  const defaults: Record<string, GithubResponse> = {
    [`repos/${REPOSITORY}`]: {
      status: 200,
      data: { id: REPOSITORY_ID, full_name: REPOSITORY },
    },
    [`repos/${REPOSITORY}/rulesets?per_page=100&page=1`]: {
      status: 200,
      data: [{ id: RULESET_ID, name: 'vowen-release-ledger' }],
    },
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}`]: {
      status: 200,
      data: fixtures.ruleset,
    },
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}/history?per_page=100&page=1`]:
      {
        status: 200,
        data: [fixtures.versionSummary],
      },
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}/history/${VERSION_ID}`]: {
      status: 200,
      data: fixtures.version,
    },
    [`repos/${REPOSITORY}/rulesets/rule-suites?ref=${encodeURIComponent('refs/heads/vowen-release-ledger')}&time_period=month&per_page=100&page=1`]:
      {
        status: 200,
        data: [fixtures.failedSuite],
      },
    [`repos/${REPOSITORY}/rulesets/rule-suites/${FAILED_SUITE_ID}`]: {
      status: 200,
      data: fixtures.failedSuite,
    },
    [`repos/${REPOSITORY}/git/ref/heads/vowen-release-ledger`]: {
      status: 404,
      data: {},
    },
    [`repos/${REPOSITORY}/git/commits/${CANDIDATE_SHA}`]: {
      status: 200,
      data: fixtures.commit,
    },
  }
  return async endpoint => {
    const custom = overrides[endpoint]
    if (typeof custom === 'function') {
      return await custom()
    }
    if (custom) {
      return custom
    }
    const response = defaults[endpoint]
    if (!response) {
      throw new Error(`Unexpected endpoint: ${endpoint}`)
    }
    return response
  }
}

function mockLegacySourceSha(t: test.TestContext): void {
  const realCreateHash = crypto.createHash.bind(crypto)
  t.mock.method(crypto, 'createHash', (algorithm: string) => {
    const hash = realCreateHash(algorithm)
    const realUpdate = hash.update.bind(hash)
    let isLegacySource = false
    hash.update = ((data: crypto.BinaryLike) => {
      if (data === 'legacy-source') {
        isLegacySource = true
      }
      return realUpdate(data)
    }) as typeof hash.update
    const realDigest = hash.digest.bind(hash)
    hash.digest = ((encoding?: crypto.BinaryToTextEncoding) =>
      isLegacySource
        ? LEGACY_LEDGER_SOURCE_SHA256
        : realDigest(encoding!)) as typeof hash.digest
    return hash
  })
}

function setupRecoveryFiles(t: test.TestContext): {
  legacySource: string
  failureLog: string
  logSha256: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recovery-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacySource = path.join(dir, 'legacy.mjs')
  const failureLog = path.join(dir, 'failure.log')
  const logContent = makeValidLog()
  writeFileSync(legacySource, 'legacy-source', 'utf8')
  writeFileSync(failureLog, logContent, 'utf8')
  const logSha256 = crypto.createHash('sha256').update(logContent).digest('hex')
  mockLegacySourceSha(t)
  return { legacySource, failureLog, logSha256 }
}

test('readLedgerRecoveryFile enforces size limits', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recovery-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'sample.txt')
  writeFileSync(file, 'hello', 'utf8')

  assert.equal(recovery.readLedgerRecoveryFile(file, 5), 'hello')
  assert.throws(
    () => recovery.readLedgerRecoveryFile(file, 4),
    /input exceeds its size limit\./,
  )
})

test('readLedgerRecoveryPages handles pagination, query params, and error bounds', async () => {
  resetMockState()
  mockState.releaseRecordRequestImpl = async endpoint => {
    if (endpoint === 'repos/a/b/items?filter=1&per_page=100&page=1') {
      return { status: 200, data: Array.from({ length: 100 }, (_, i) => i) }
    }
    if (endpoint === 'repos/a/b/items?filter=1&per_page=100&page=2') {
      return { status: 200, data: [100, 101] }
    }
    throw new Error(`Unexpected: ${endpoint}`)
  }
  const rows = await recovery.readLedgerRecoveryPages(
    'repos/a/b/items?filter=1',
  )
  assert.equal(rows.length, 102)

  for (const response of [
    { status: 500, data: [] },
    { status: 200, data: { not: 'array' } },
    { status: 200, data: Array.from({ length: 101 }, () => 1) },
  ]) {
    mockState.releaseRecordRequestImpl = async () => response
    await assert.rejects(
      () => recovery.readLedgerRecoveryPages('repos/a/b/items'),
      /history listing is incomplete\./,
    )
  }

  mockState.releaseRecordRequestImpl = async () => ({
    status: 200,
    data: Array.from({ length: 100 }, () => 1),
  })
  await assert.rejects(
    () => recovery.readLedgerRecoveryPages('repos/a/b/items'),
    /exceeds the complete-read limit\./,
  )
})

test('collectLedgerRecoveryEvidence validates repository, ruleset, and versions', async () => {
  resetMockState()
  const fixtures = makeFixtures()
  const config = {
    rulesetId: RULESET_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failureLog: 'unused',
    legacySource: 'unused',
    dryRun: true,
  }

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  const collected = await recovery.collectLedgerRecoveryEvidence(
    REPOSITORY,
    config,
    LOG_SHA256,
  )
  assert.equal(collected.repositoryId, REPOSITORY_ID)

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}`]: {
      status: 200,
      data: { id: REPOSITORY_ID, full_name: 'Other/repo' },
    },
  })
  await assert.rejects(
    () =>
      recovery.collectLedgerRecoveryEvidence(REPOSITORY, config, LOG_SHA256),
    /repository identity changed\./,
  )

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}`]: {
      status: 200,
      data: { id: 'bad', full_name: REPOSITORY },
    },
  })
  await assert.rejects(
    () =>
      recovery.collectLedgerRecoveryEvidence(REPOSITORY, config, LOG_SHA256),
    /repository identity changed\./,
  )

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/rulesets?per_page=100&page=1`]: {
      status: 200,
      data: [{ id: 999, name: 'vowen-release-ledger' }],
    },
  })
  await assert.rejects(
    () =>
      recovery.collectLedgerRecoveryEvidence(REPOSITORY, config, LOG_SHA256),
    /protection identity is ambiguous\./,
  )

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}/history?per_page=100&page=1`]:
      {
        status: 200,
        data: [],
      },
  })
  await assert.rejects(
    () =>
      recovery.collectLedgerRecoveryEvidence(REPOSITORY, config, LOG_SHA256),
    /protection has changed\./,
  )

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}/history?per_page=100&page=1`]:
      {
        status: 200,
        data: [{ ...fixtures.versionSummary, version_id: 0 }],
      },
  })
  await assert.rejects(
    () =>
      recovery.collectLedgerRecoveryEvidence(REPOSITORY, config, LOG_SHA256),
    /version is invalid\./,
  )
})

test('verifyRecoveredLedger, verifyRecoveredLedgerReceipt, validateRecoveredLedgerReceipt, and resumeRecoveredLedger', async () => {
  resetMockState()
  const timestamps = makeTimestamps()
  const fixtures = makeFixtures(timestamps)
  const evidence = makeEvidence(timestamps)
  const receipt = makeReceipt(evidence)

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  await recovery.verifyRecoveredLedger(REPOSITORY, CANDIDATE_SHA, {
    object: { sha: CANDIDATE_SHA },
  })
  await recovery.verifyRecoveredLedgerReceipt(REPOSITORY, receipt, {
    object: { sha: CANDIDATE_SHA },
  })

  await assert.rejects(
    () =>
      recovery.verifyRecoveredLedger(REPOSITORY, CANDIDATE_SHA, {
        object: { sha: FAILED_SHA },
      }),
    /does not match the signed parentless candidate\./,
  )
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/commits/${CANDIDATE_SHA}`]: {
      status: 404,
      data: {},
    },
  })
  await assert.rejects(
    () =>
      recovery.verifyRecoveredLedger(REPOSITORY, CANDIDATE_SHA, {
        object: { sha: CANDIDATE_SHA },
      }),
    /does not match the signed parentless candidate\./,
  )
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/commits/${CANDIDATE_SHA}`]: {
      status: 200,
      data: { ...fixtures.commit, verification: { verified: false } },
    },
  })
  await assert.rejects(
    () =>
      recovery.verifyRecoveredLedger(REPOSITORY, CANDIDATE_SHA, {
        object: { sha: CANDIDATE_SHA },
      }),
    /does not match the signed parentless candidate\./,
  )

  await assert.rejects(
    () =>
      recovery.verifyRecoveredLedgerReceipt(
        REPOSITORY,
        { ...receipt, recovery: undefined },
        { object: { sha: CANDIDATE_SHA } },
      ),
    /without its recovery receipt\./,
  )

  recovery.validateRecoveredLedgerReceipt(undefined, evidence)
  recovery.validateRecoveredLedgerReceipt(receipt, evidence)
  assert.throws(
    () =>
      recovery.validateRecoveredLedgerReceipt(
        { ...receipt, recovery: undefined },
        evidence,
      ),
    /conflicts with an existing initialization receipt\./,
  )
  assert.throws(
    () =>
      recovery.validateRecoveredLedgerReceipt(
        { ...receipt, freshSetup: true },
        evidence,
      ),
    /conflicts with an existing initialization receipt\./,
  )
  assert.throws(
    () =>
      recovery.validateRecoveredLedgerReceipt(
        receipt,
        makeEvidence(timestamps, 'd'.repeat(64)),
      ),
    /conflicts with an existing initialization receipt\./,
  )

  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  await assert.rejects(
    () =>
      recovery.resumeRecoveredLedger(
        REPOSITORY,
        undefined,
        { object: { sha: CANDIDATE_SHA } },
        { dryRun: false, evidence },
      ),
    /without its recovery receipt\./,
  )

  const dryResumed = await recovery.resumeRecoveredLedger(
    REPOSITORY,
    receipt,
    { object: { sha: CANDIDATE_SHA } },
    { dryRun: true, evidence },
  )
  assert.equal(dryResumed.recovered, true)
  assert.equal(dryResumed.dryRun, true)
  assert.equal(mockState.writeReceiptCalls.length, 0)

  const completedResumed = await recovery.resumeRecoveredLedger(
    REPOSITORY,
    { ...receipt, state: 'completed', completedSha: CANDIDATE_SHA },
    { object: { sha: CANDIDATE_SHA } },
    { dryRun: false, evidence },
  )
  assert.equal(completedResumed.recovered, true)
  assert.equal(mockState.writeReceiptCalls.length, 0)

  const pendingResumed = await recovery.resumeRecoveredLedger(
    REPOSITORY,
    receipt,
    { object: { sha: CANDIDATE_SHA } },
    { dryRun: false, evidence },
  )
  assert.equal(pendingResumed.recovered, true)
  assert.equal(pendingResumed.dryRun, false)
  assert.equal(mockState.writeReceiptCalls.length, 1)
  assert.equal(mockState.writeReceiptCalls[0]?.receipt.state, 'completed')
  assert.equal(
    mockState.writeReceiptCalls[0]?.receipt.completedSha,
    CANDIDATE_SHA,
  )
})

test('resolveLedgerRecoveryDestination validates git origin push URL', async () => {
  resetMockState()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: `git@github.com:${REPOSITORY.toLowerCase()}.git\r\n`,
    stderr: '',
  })
  assert.equal(
    await recovery.resolveLedgerRecoveryDestination(REPOSITORY),
    `git@github.com:${REPOSITORY.toLowerCase()}.git`,
  )

  for (const result of [
    { code: 1, stdout: `git@github.com:${REPOSITORY}.git\n`, stderr: 'err' },
    { code: 0, stdout: '', stderr: '' },
    {
      code: 0,
      stdout: `git@github.com:${REPOSITORY}.git\ngit@github.com:${REPOSITORY}.git\n`,
      stderr: '',
    },
    { code: 0, stdout: 'git@github.com:Other/repo.git\n', stderr: '' },
  ]) {
    mockState.runCaptureImpl = async () => result
    await assert.rejects(
      () => recovery.resolveLedgerRecoveryDestination(REPOSITORY),
      /push destination differs from its repository\./,
    )
  }
})

test('ensureLedgerRecoveryCandidate reuses existing or validates newly created candidate', async () => {
  resetMockState()
  const timestamps = makeTimestamps()
  const evidence = makeEvidence(timestamps)
  const existing = makeReceipt(evidence)

  assert.equal(
    await recovery.ensureLedgerRecoveryCandidate(
      REPOSITORY,
      existing,
      evidence,
    ),
    existing,
  )
  assert.equal(mockState.createGenesisCalls.length, 0)

  const baseCreated: ReleaseLedgerInitializationReceipt = {
    repository: REPOSITORY.toLowerCase(),
    ref: 'refs/heads/vowen-release-ledger',
    sha: CANDIDATE_SHA,
    state: 'pending',
    createdAt: timestamps.createdAt,
    freshSetup: false,
  }
  mockState.readReceiptImpl = () => baseCreated
  const created = await recovery.ensureLedgerRecoveryCandidate(
    REPOSITORY,
    undefined,
    evidence,
  )
  assert.equal(created.sha, CANDIDATE_SHA)
  assert.deepEqual(created.recovery?.evidence, evidence)
  assert.equal(mockState.writeReceiptCalls.length, 1)

  for (const badReceipt of [
    undefined,
    { ...baseCreated, sha: FAILED_SHA },
    { ...baseCreated, freshSetup: true },
    { ...baseCreated, state: 'completed' as const },
  ]) {
    mockState.readReceiptImpl = () => badReceipt
    await assert.rejects(
      () =>
        recovery.ensureLedgerRecoveryCandidate(REPOSITORY, undefined, evidence),
      /candidate receipt is invalid\./,
    )
  }
})

test('recoverReleaseLedgerInitialization handles dry-run, resume, and full recovery flows', async t => {
  resetMockState()
  const { legacySource, failureLog, logSha256 } = setupRecoveryFiles(t)
  const timestamps = makeTimestamps()
  const fixtures = makeFixtures(timestamps)
  const evidence = makeEvidence(timestamps, logSha256)
  const receipt = makeReceipt(evidence)

  // 1. Dry-run when branch does not exist
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  const dryResult = await recovery.recoverReleaseLedgerInitialization({
    rulesetId: RULESET_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failureLog,
    legacySource,
    dryRun: true,
  })
  assert.deepEqual(dryResult, {
    __proto__: null,
    recovered: false,
    eligible: true,
    dryRun: true,
    evidence,
  })

  // 2. Existing branch resumes with valid receipt
  resetMockState()
  mockState.readReceiptImpl = () => receipt
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/ref/heads/vowen-release-ledger`]: {
      status: 200,
      data: { object: { sha: CANDIDATE_SHA } },
    },
    [`repos/${REPOSITORY}/rulesets/rule-suites?ref=${encodeURIComponent('refs/heads/vowen-release-ledger')}&time_period=month&per_page=100&page=1`]:
      {
        status: 200,
        data: [
          fixtures.failedSuite,
          {
            ...fixtures.failedSuite,
            id: 405,
            result: 'pass',
            after_sha: CANDIDATE_SHA,
          },
        ],
      },
  })
  const resumed = await recovery.recoverReleaseLedgerInitialization({
    rulesetId: RULESET_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failureLog,
    legacySource,
    dryRun: false,
  })
  assert.equal(resumed.recovered, true)
  assert.equal(mockState.writeReceiptCalls.length, 1)
  assert.equal(mockState.writeReceiptCalls[0]?.receipt.state, 'completed')

  // 3. Missing branch with already-completed receipt fails
  resetMockState()
  mockState.readReceiptImpl = () => ({ ...receipt, state: 'completed' })
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  await assert.rejects(
    () =>
      recovery.recoverReleaseLedgerInitialization({
        rulesetId: RULESET_ID,
        failedSuiteId: FAILED_SUITE_ID,
        failureLog,
        legacySource,
        dryRun: false,
      }),
    /completed release ledger is missing/,
  )

  // 4. Full recovery succeeds (creating candidate, pushing, and verifying)
  resetMockState()
  let readCount = 0
  let refChecks = 0
  const baseCreated: ReleaseLedgerInitializationReceipt = {
    repository: REPOSITORY.toLowerCase(),
    ref: 'refs/heads/vowen-release-ledger',
    sha: CANDIDATE_SHA,
    state: 'pending',
    createdAt: timestamps.createdAt,
    freshSetup: false,
  }
  mockState.readReceiptImpl = () => {
    readCount += 1
    return readCount === 1 ? undefined : baseCreated
  }
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/ref/heads/vowen-release-ledger`]: () => {
      refChecks += 1
      return refChecks <= 2
        ? { status: 404, data: {} }
        : { status: 200, data: { object: { sha: CANDIDATE_SHA } } }
    },
  })
  const fullResult = await recovery.recoverReleaseLedgerInitialization({
    rulesetId: RULESET_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failureLog,
    legacySource,
    dryRun: false,
  })
  assert.equal(fullResult.recovered, true)
  assert.equal(fullResult.dryRun, false)
  assert.equal(mockState.pushGenesisCalls.length, 1)
  assert.equal(mockState.writeReceiptCalls.at(-1)?.receipt.state, 'completed')
})

test('recoverReleaseLedgerInitialization handles recheck drift, push failures/races, and post-push policy drift', async t => {
  const { legacySource, failureLog, logSha256 } = setupRecoveryFiles(t)
  const timestamps = makeTimestamps()
  const fixtures = makeFixtures(timestamps)
  const evidence = makeEvidence(timestamps, logSha256)
  const receipt = makeReceipt(evidence)

  // 1. Evidence or ref changed before branch creation
  resetMockState()
  mockState.readReceiptImpl = () => receipt
  let refChecks = 0
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/ref/heads/vowen-release-ledger`]: () => {
      refChecks += 1
      return refChecks === 1
        ? { status: 404, data: {} }
        : { status: 200, data: { object: { sha: CANDIDATE_SHA } } }
    },
  })
  await assert.rejects(
    () =>
      recovery.recoverReleaseLedgerInitialization({
        rulesetId: RULESET_ID,
        failedSuiteId: FAILED_SUITE_ID,
        failureLog,
        legacySource,
        dryRun: false,
      }),
    /evidence changed before branch creation\./,
  )

  // 2. Push throws and remote ref is still 404
  resetMockState()
  mockState.readReceiptImpl = () => receipt
  mockState.pushGenesisImpl = async () => {
    throw new Error('push failed')
  }
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures)
  await assert.rejects(
    () =>
      recovery.recoverReleaseLedgerInitialization({
        rulesetId: RULESET_ID,
        failedSuiteId: FAILED_SUITE_ID,
        failureLog,
        legacySource,
        dryRun: false,
      }),
    /creation failed; preserve the pending receipt and retry\./,
  )

  // 3. Push throws due to race, but remote ref exists and is verified, then post-push history drifts
  resetMockState()
  mockState.readReceiptImpl = () => receipt
  mockState.pushGenesisImpl = async () => {
    throw new Error('push raced')
  }
  let raceRefChecks = 0
  let historyChecks = 0
  mockState.releaseRecordRequestImpl = createApiRouter(fixtures, {
    [`repos/${REPOSITORY}/git/ref/heads/vowen-release-ledger`]: () => {
      raceRefChecks += 1
      return raceRefChecks <= 2
        ? { status: 404, data: {} }
        : { status: 200, data: { object: { sha: CANDIDATE_SHA } } }
    },
    [`repos/${REPOSITORY}/rulesets/${RULESET_ID}/history?per_page=100&page=1`]:
      () => {
        historyChecks += 1
        return {
          status: 200,
          data:
            historyChecks <= 2
              ? [fixtures.versionSummary]
              : [{ ...fixtures.versionSummary, version_id: VERSION_ID + 1 }],
        }
      },
  })
  await assert.rejects(
    () =>
      recovery.recoverReleaseLedgerInitialization({
        rulesetId: RULESET_ID,
        failedSuiteId: FAILED_SUITE_ID,
        failureLog,
        legacySource,
        dryRun: false,
      }),
    /protection changed during branch creation\./,
  )
})
