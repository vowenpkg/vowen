import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { EMPTY_GIT_TREE_SHA } from '../../../../../.vowen/scripts/release/record/genesis-validation.mts'
import { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from '../../../../../.vowen/scripts/release/record/genesis-contract.mts'
import type { ReleaseLedgerInitializationReceipt } from '../../../../../.vowen/scripts/release/record/genesis.mts'
import type * as GithubStoreModule from '../../../../../.vowen/scripts/release/record/github.mts'
import {
  RELEASE_RECORD_BRANCH,
  releaseRecordPath,
  reserveReleaseRecord,
  transitionReleaseRecord,
} from '../../../../../.vowen/scripts/release/record/model.mts'
import type { ReleaseRecord } from '../../../../../.vowen/scripts/release/record/model.mts'

interface CaptureResult {
  code: number
  stdout: string
  stderr?: string | undefined
}

interface MockGithubResponse {
  status: number
  data: unknown
}

interface MockState {
  runCapture: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<CaptureResult>
  releaseRecordRequest: (
    endpoint: string,
    options?: { body?: unknown | undefined; method?: string | undefined },
  ) => Promise<MockGithubResponse>
  releaseRecordList: (endpoint: string) => Promise<unknown[]>
  resolveReleaseRecordRepository: () => Promise<string>
  createReleaseLedgerGenesis: (
    repository: string,
    options?: {
      freshSetup?: boolean | undefined
      repositoryPath?: string | undefined
    },
  ) => Promise<string>
  pushReleaseLedgerGenesis: (
    repository: string,
    candidateSha: string,
    destination: string,
    options?: { repositoryPath?: string | undefined },
  ) => Promise<void>
  readInitializationReceipt: (
    repository: string,
    repositoryPath: string,
  ) => ReleaseLedgerInitializationReceipt | undefined
  writeInitializationReceipt: (
    receipt: ReleaseLedgerInitializationReceipt,
    repositoryPath: string,
  ) => void
  hasPendingBoundFreshReleaseLedgerReceipt: (
    receipt: ReleaseLedgerInitializationReceipt | undefined,
  ) => boolean
  resumeFreshReleaseLedgerInitialization: (
    repository: string,
  ) => Promise<boolean>
}

const MOCK_KEY = Symbol.for('vowen.release.record.github.test.mocks')
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'release/record/github.mts'),
).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

function defaultMockState(): MockState {
  return {
    runCapture: async () => ({ code: 1, stdout: '' }),
    releaseRecordRequest: async () => ({ status: 404, data: {} }),
    releaseRecordList: async () => [],
    resolveReleaseRecordRepository: async () => 'owner/repo',
    createReleaseLedgerGenesis: async () => GENESIS_SHA,
    pushReleaseLedgerGenesis: async () => {},
    readInitializationReceipt: () => undefined,
    writeInitializationReceipt: () => {},
    hasPendingBoundFreshReleaseLedgerReceipt: () => false,
    resumeFreshReleaseLedgerInitialization: async () => false,
  }
}

const mockState: MockState = defaultMockState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SHARED_URL = 'mock:release-record-github-shared'
const MOCK_GENESIS_URL = 'mock:release-record-github-genesis'
const MOCK_FRESH_URL = 'mock:release-record-github-fresh'
const MOCK_REQUEST_URL = 'mock:release-record-github-request'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_SHARED_URL,
    `
const state = globalThis[Symbol.for('vowen.release.record.github.test.mocks')]
export const rootPath = '/mock-repo'
export function runCapture(cmd, args, cwd) {
  return state.runCapture(cmd, args, cwd)
}
`,
  ],
  [
    MOCK_GENESIS_URL,
    `
import { validRepositorySlug as realValidSlug } from '${scriptUrl('release/record/genesis.mts')}'
const state = globalThis[Symbol.for('vowen.release.record.github.test.mocks')]
export const validRepositorySlug = realValidSlug
export function createReleaseLedgerGenesis(repository, options) {
  return state.createReleaseLedgerGenesis(repository, options)
}
export function pushReleaseLedgerGenesis(repository, candidateSha, destination, options) {
  return state.pushReleaseLedgerGenesis(repository, candidateSha, destination, options)
}
export function readInitializationReceipt(repository, repositoryPath) {
  return state.readInitializationReceipt(repository, repositoryPath)
}
export function writeInitializationReceipt(receipt, repositoryPath) {
  return state.writeInitializationReceipt(receipt, repositoryPath)
}
`,
  ],
  [
    MOCK_FRESH_URL,
    `
const state = globalThis[Symbol.for('vowen.release.record.github.test.mocks')]
export function hasPendingBoundFreshReleaseLedgerReceipt(receipt) {
  return state.hasPendingBoundFreshReleaseLedgerReceipt(receipt)
}
export function resumeFreshReleaseLedgerInitialization(repository) {
  return state.resumeFreshReleaseLedgerInitialization(repository)
}
`,
  ],
  [
    MOCK_REQUEST_URL,
    `
const state = globalThis[Symbol.for('vowen.release.record.github.test.mocks')]
export function releaseRecordRequest(endpoint, options) {
  return state.releaseRecordRequest(endpoint, options)
}
export function releaseRecordList(endpoint) {
  return state.releaseRecordList(endpoint)
}
export function resolveReleaseRecordRepository() {
  return state.resolveReleaseRecordRepository()
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === './genesis.mts') {
        return { shortCircuit: true, url: MOCK_GENESIS_URL }
      }
      if (specifier === './fresh-resume.mts') {
        return { shortCircuit: true, url: MOCK_FRESH_URL }
      }
      if (specifier === './github-request.mts') {
        return { shortCircuit: true, url: MOCK_REQUEST_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const githubStore = (await import(TARGET_URL)) as typeof GithubStoreModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const REPO = 'Owner/Repo'
const SOURCE_SHA = '0123456789abcdef0123456789abcdef01234567'
const GENESIS_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const EXPECTED_REF = `refs/heads/${RELEASE_RECORD_BRANCH}`

function resetMocks(t: test.TestContext): void {
  Object.assign(mockState, defaultMockState())
  t.after(() => {
    Object.assign(mockState, defaultMockState())
  })
}

function validRuleset(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 42,
    name: RELEASE_RECORD_BRANCH,
    target: 'branch',
    enforcement: 'active',
    created_at: '2026-06-15T10:20:30Z',
    bypass_actors: [],
    conditions: {
      ref_name: {
        include: [EXPECTED_REF],
        exclude: [],
      },
    },
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'required_linear_history' },
    ],
    ...overrides,
  }
}

function validGenesisCommit(
  repository: string,
  sha: string,
): Record<string, unknown> {
  return {
    sha,
    message: `${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${repository.toLowerCase()}`,
    verification: { verified: true },
    parents: [],
    tree: { sha: EMPTY_GIT_TREE_SHA },
  }
}

function commitEntry(record: ReleaseRecord): Record<string, unknown> {
  return {
    commit: {
      message: `chore(release): record ${record.state}\n\n${githubStore.RELEASE_RECORD_MARKER}${JSON.stringify(record)}`,
    },
  }
}

function baseReceipt(
  overrides: Partial<ReleaseLedgerInitializationReceipt> = {},
): ReleaseLedgerInitializationReceipt {
  return {
    repository: REPO.toLowerCase(),
    ref: EXPECTED_REF,
    sha: GENESIS_SHA,
    state: 'pending',
    createdAt: '2026-06-15T10:20:30.000Z',
    freshSetup: true,
    ...overrides,
  }
}

test('parseReleaseRecordCommit parses valid marker commits and rejects malformed payloads', () => {
  const record = reserveReleaseRecord({
    registry: 'npm',
    name: '@vowen/pkg',
    version: '1.0.0',
    sourceSha: SOURCE_SHA,
  })
  assert.deepEqual(
    githubStore.parseReleaseRecordCommit(commitEntry(record)),
    JSON.parse(JSON.stringify(record)),
  )

  assert.throws(() => githubStore.parseReleaseRecordCommit(null), TypeError)
  assert.throws(() => githubStore.parseReleaseRecordCommit([]), TypeError)
  assert.throws(
    () => githubStore.parseReleaseRecordCommit({ commit: { message: '' } }),
    TypeError,
  )
  assert.throws(
    () =>
      githubStore.parseReleaseRecordCommit({
        commit: { message: 'no marker here' },
      }),
    /unrecognized record modification/,
  )
  assert.throws(
    () =>
      githubStore.parseReleaseRecordCommit({
        commit: {
          message: `${githubStore.RELEASE_RECORD_MARKER}{}\n${githubStore.RELEASE_RECORD_MARKER}{}`,
        },
      }),
    /unrecognized record modification/,
  )
})

test('ensureReleaseRecordProtection validates existing ruleset policies', async t => {
  resetMocks(t)

  const detailWithoutBypass = validRuleset()
  delete detailWithoutBypass['bypass_actors']

  mockState.releaseRecordList = async () => [
    { id: 42, name: RELEASE_RECORD_BRANCH },
  ]
  mockState.releaseRecordRequest = async () => ({
    status: 200,
    data: detailWithoutBypass,
  })
  await githubStore.ensureReleaseRecordProtection(REPO, { setup: false })

  await assert.rejects(
    () => githubStore.ensureReleaseRecordProtection(REPO, { setup: true }),
    /differs from the required append-only branch policy/,
  )

  const badVariants: Array<Record<string, unknown>> = [
    validRuleset({ enforcement: 'evaluate' }),
    validRuleset({ target: 'tag' }),
    validRuleset({ conditions: { ref_name: { include: [], exclude: [] } } }),
    validRuleset({
      conditions: {
        ref_name: { include: [EXPECTED_REF], exclude: ['refs/heads/other'] },
      },
    }),
    validRuleset({ bypass_actors: [{ actor_id: 1 }] }),
    validRuleset({ rules: 'not-an-array' }),
    validRuleset({
      rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }],
    }),
  ]

  for (let i = 0, { length } = badVariants; i < length; i += 1) {
    mockState.releaseRecordRequest = async () => ({
      status: 200,
      data: badVariants[i]!,
    })
    await assert.rejects(
      () => githubStore.ensureReleaseRecordProtection(REPO),
      /differs from the required append-only branch policy/,
    )
  }
})

test('ensureReleaseRecordProtection creates protection on setup and handles POST race errors', async t => {
  resetMocks(t)

  mockState.releaseRecordList = async () => []
  await assert.rejects(
    () => githubStore.ensureReleaseRecordProtection(REPO),
    /protection is missing/,
  )

  let created = false
  const requests: Array<{
    endpoint: string
    method?: string | undefined
    body?: unknown
  }> = []
  mockState.releaseRecordList = async () =>
    created ? [{ id: 42, name: RELEASE_RECORD_BRANCH }] : []
  mockState.releaseRecordRequest = async (endpoint, options) => {
    requests.push({ endpoint, method: options?.method, body: options?.body })
    if (options?.method === 'POST') {
      created = true
      return { status: 201, data: validRuleset() }
    }
    return { status: 200, data: validRuleset() }
  }
  await githubStore.ensureReleaseRecordProtection(REPO, { setup: true })
  assert.equal(requests[0]?.method, 'POST')

  created = false
  mockState.releaseRecordRequest = async (_endpoint, options) => {
    if (options?.method === 'POST') {
      created = true
      throw new Error('race 422')
    }
    return { status: 200, data: validRuleset() }
  }
  await githubStore.ensureReleaseRecordProtection(REPO, { setup: true })

  mockState.releaseRecordList = async () => []
  mockState.releaseRecordRequest = async () => {
    throw new Error('post failed')
  }
  await assert.rejects(
    () => githubStore.ensureReleaseRecordProtection(REPO, { setup: true }),
    /protection is missing/,
  )
})

test('createReleaseRecordStore validates repository slug and missing branch without setup', async t => {
  resetMocks(t)

  mockState.resolveReleaseRecordRepository = async () => 'invalid-slug'
  await assert.rejects(
    () => githubStore.createReleaseRecordStore(),
    /owner\/name slug/,
  )

  mockState.resolveReleaseRecordRepository = async () => REPO
  mockState.releaseRecordRequest = async () => ({ status: 404, data: {} })
  await assert.rejects(
    () => githubStore.createReleaseRecordStore(),
    /branch is missing/,
  )
})

test('createReleaseRecordStore initializes missing ledger on setup including fresh resume and error guards', async t => {
  resetMocks(t)

  // Case 1: fresh resume succeeds immediately when branch is 404
  mockState.releaseRecordRequest = async () => ({ status: 404, data: {} })
  mockState.readInitializationReceipt = () =>
    baseReceipt({ rulesetId: '42', rulesetCreatedAt: '2026-06-15T10:20:30Z' })
  mockState.hasPendingBoundFreshReleaseLedgerReceipt = () => true
  mockState.resumeFreshReleaseLedgerInitialization = async () => true
  await githubStore.createReleaseRecordStore({ repository: REPO, setup: true })

  // Case 2: fresh resume returns false and existing protection rule blocks initialization
  mockState.resumeFreshReleaseLedgerInitialization = async () => false
  mockState.releaseRecordList = async () => [
    { id: 42, name: RELEASE_RECORD_BRANCH },
  ]
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /branch is missing while its protection exists/,
  )

  // Case 3: prior receipt exists while ref and protection are missing
  mockState.hasPendingBoundFreshReleaseLedgerReceipt = () => false
  mockState.releaseRecordList = async () => []
  mockState.readInitializationReceipt = () => baseReceipt()
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /prior release ledger initialization receipt exists/,
  )

  // Case 4: origin mismatch or bad git push destinations
  mockState.readInitializationReceipt = () => undefined
  mockState.resolveReleaseRecordRepository = async () => 'other/repo'
  mockState.runCapture = async () => ({
    code: 0,
    stdout: 'https://github.com/owner/repo.git\n',
  })
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /destination does not match the repository origin/,
  )

  mockState.resolveReleaseRecordRepository = async () => REPO
  const badPushOutputs: CaptureResult[] = [
    { code: 1, stdout: 'https://github.com/owner/repo.git\n' },
    { code: 0, stdout: '' },
    {
      code: 0,
      stdout:
        'https://github.com/owner/repo.git\nhttps://github.com/owner/repo.git\n',
    },
    { code: 0, stdout: 'https://gitlab.com/owner/repo.git\n' },
  ]
  for (let i = 0, { length } = badPushOutputs; i < length; i += 1) {
    mockState.runCapture = async () => badPushOutputs[i]!
    await assert.rejects(
      () =>
        githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
      /Cannot resolve a GitHub release ledger push destination/,
    )
  }

  mockState.runCapture = async () => ({
    code: 0,
    stdout: 'https://github.com/other/repo.git\n',
  })
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /destination does not match the repository origin/,
  )
})

test('initializeMissingReleaseLedger checks post-genesis receipt, protection, binding, ref creation, and races', async t => {
  resetMocks(t)

  const setupBase = () => {
    mockState.resolveReleaseRecordRepository = async () => REPO
    mockState.runCapture = async () => ({
      code: 0,
      stdout: 'git@github.com:owner/repo.git\n',
    })
  }

  // Missing receipt after createReleaseLedgerGenesis
  setupBase()
  let ruleCreated = false
  mockState.releaseRecordList = async () =>
    ruleCreated ? [{ id: 42, name: RELEASE_RECORD_BRANCH }] : []
  mockState.releaseRecordRequest = async (endpoint, options) => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return { status: 404, data: {} }
    }
    if (options?.method === 'POST') {
      ruleCreated = true
      return { status: 201, data: validRuleset() }
    }
    return { status: 200, data: validRuleset() }
  }
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /initialization receipt is unavailable/,
  )

  // Protection disappeared right before binding
  setupBase()
  let listCall = 0
  let currentReceipt: ReleaseLedgerInitializationReceipt | undefined
  mockState.readInitializationReceipt = () => currentReceipt
  mockState.createReleaseLedgerGenesis = async () => {
    currentReceipt = baseReceipt()
    return GENESIS_SHA
  }
  mockState.releaseRecordList = async () => {
    listCall += 1
    if (listCall === 3) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    return []
  }
  mockState.releaseRecordRequest = async (endpoint, options) => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return { status: 404, data: {} }
    }
    if (options?.method === 'POST') {
      return { status: 201, data: validRuleset() }
    }
    return { status: 200, data: validRuleset() }
  }
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /protection disappeared during setup/,
  )

  // bindFreshSetupProtection: non-fresh receipt
  setupBase()
  currentReceipt = undefined
  mockState.createReleaseLedgerGenesis = async () => {
    currentReceipt = baseReceipt({ freshSetup: false })
    return GENESIS_SHA
  }
  mockState.releaseRecordList = async () =>
    currentReceipt ? [{ id: 42, name: RELEASE_RECORD_BRANCH }] : []
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /does not prove a fresh setup preflight/,
  )

  // bindFreshSetupProtection: mismatched ruleset details
  const bindMismatchCases: Array<{
    ruleset: Record<string, unknown>
    receiptOverrides?: Partial<ReleaseLedgerInitializationReceipt>
  }> = [
    { ruleset: validRuleset({ id: 99 }) },
    { ruleset: validRuleset({ created_at: '2026-06-15T10:20:29.000Z' }) },
    { ruleset: validRuleset({ enforcement: 'disabled' }) },
    {
      ruleset: validRuleset(),
      receiptOverrides: {
        rulesetId: '41',
        rulesetCreatedAt: '2026-06-15T10:20:30Z',
      },
    },
    {
      ruleset: validRuleset(),
      receiptOverrides: {
        rulesetId: '42',
        rulesetCreatedAt: '2026-06-15T10:20:31Z',
      },
    },
  ]
  for (let i = 0, { length } = bindMismatchCases; i < length; i += 1) {
    const mismatch = bindMismatchCases[i]!
    setupBase()
    currentReceipt = undefined
    let detailCall = 0
    mockState.createReleaseLedgerGenesis = async () => {
      currentReceipt = baseReceipt(mismatch.receiptOverrides)
      return GENESIS_SHA
    }
    mockState.releaseRecordList = async () =>
      currentReceipt ? [{ id: 42, name: RELEASE_RECORD_BRANCH }] : []
    mockState.releaseRecordRequest = async (endpoint, options) => {
      if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
        return { status: 404, data: {} }
      }
      if (options?.method === 'POST') {
        return { status: 201, data: validRuleset() }
      }
      if (endpoint.endsWith('/rulesets/42')) {
        detailCall += 1
        return {
          status: 200,
          data: detailCall === 1 ? validRuleset() : mismatch.ruleset,
        }
      }
      return { status: 200, data: validRuleset() }
    }
    await assert.rejects(
      () =>
        githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
      /protection does not match the fresh setup receipt/,
    )
  }

  // createReleaseLedgerRef: branch changed after push
  setupBase()
  const writtenReceipts: ReleaseLedgerInitializationReceipt[] = []
  currentReceipt = undefined
  let pushed = false
  mockState.createReleaseLedgerGenesis = async () => {
    currentReceipt = baseReceipt()
    return GENESIS_SHA
  }
  mockState.writeInitializationReceipt = receipt => {
    currentReceipt = receipt
    writtenReceipts.push(receipt)
  }
  mockState.pushReleaseLedgerGenesis = async () => {
    pushed = true
  }
  mockState.releaseRecordList = async () =>
    currentReceipt ? [{ id: 42, name: RELEASE_RECORD_BRANCH }] : []
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return pushed
        ? { status: 200, data: { object: { sha: OTHER_SHA } } }
        : { status: 404, data: {} }
    }
    return { status: 200, data: validRuleset() }
  }
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /changed during genesis creation/,
  )

  // createReleaseLedgerRef: push fails and ref is still 404 -> rethrows push error
  setupBase()
  currentReceipt = undefined
  mockState.pushReleaseLedgerGenesis = async () => {
    throw new Error('push failed cleanly')
  }
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return { status: 404, data: {} }
    }
    return { status: 200, data: validRuleset() }
  }
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /push failed cleanly/,
  )

  // createReleaseLedgerRef: push fails due to race, ref exists, verifyRemoteGenesis fails
  setupBase()
  currentReceipt = undefined
  let racedExists = false
  mockState.pushReleaseLedgerGenesis = async () => {
    racedExists = true
    throw new Error('race non-fast-forward')
  }
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return racedExists
        ? { status: 200, data: { object: { sha: OTHER_SHA } } }
        : { status: 404, data: {} }
    }
    if (endpoint.includes('/git/commits/')) {
      return { status: 500, data: {} }
    }
    return { status: 200, data: validRuleset() }
  }
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /not a verified parentless commit/,
  )

  // createReleaseLedgerRef: push race succeeds and completes initialization
  setupBase()
  currentReceipt = undefined
  writtenReceipts.length = 0
  racedExists = false
  mockState.pushReleaseLedgerGenesis = async () => {
    racedExists = true
    throw new Error('race non-fast-forward')
  }
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return racedExists
        ? { status: 200, data: { object: { sha: OTHER_SHA } } }
        : { status: 404, data: {} }
    }
    if (endpoint.endsWith(`/git/commits/${OTHER_SHA}`)) {
      return { status: 200, data: validGenesisCommit(REPO, OTHER_SHA) }
    }
    return { status: 200, data: validRuleset() }
  }
  await githubStore.createReleaseRecordStore({ repository: REPO, setup: true })
  assert.equal(writtenReceipts.length, 2)
  assert.equal(writtenReceipts[0]?.rulesetId, '42')
  assert.equal(writtenReceipts[1]?.state, 'completed')
  assert.equal(writtenReceipts[1]?.completedSha, OTHER_SHA)

  // Full happy path without race
  setupBase()
  currentReceipt = undefined
  writtenReceipts.length = 0
  pushed = false
  mockState.pushReleaseLedgerGenesis = async () => {
    pushed = true
  }
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return pushed
        ? { status: 200, data: { object: { sha: GENESIS_SHA } } }
        : { status: 404, data: {} }
    }
    if (endpoint.endsWith(`/git/commits/${GENESIS_SHA}`)) {
      return { status: 200, data: validGenesisCommit(REPO, GENESIS_SHA) }
    }
    return { status: 200, data: validRuleset() }
  }
  await githubStore.createReleaseRecordStore({ repository: REPO, setup: true })
  assert.equal(writtenReceipts.at(-1)?.state, 'completed')
  assert.equal(writtenReceipts.at(-1)?.completedSha, GENESIS_SHA)
})

test('createReleaseRecordStore handles existing branch resume and pending receipt settlement', async t => {
  resetMocks(t)

  mockState.releaseRecordList = async () => [
    { id: 42, name: RELEASE_RECORD_BRANCH },
  ]
  mockState.releaseRecordRequest = async endpoint => {
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return { status: 200, data: { object: { sha: GENESIS_SHA } } }
    }
    if (endpoint.endsWith(`/git/commits/${GENESIS_SHA}`)) {
      return { status: 200, data: validGenesisCommit(REPO, GENESIS_SHA) }
    }
    return { status: 200, data: validRuleset() }
  }

  // Fresh resume eligible -> false throws
  mockState.readInitializationReceipt = () =>
    baseReceipt({ rulesetId: '42', rulesetCreatedAt: '2026-06-15T10:20:30Z' })
  mockState.hasPendingBoundFreshReleaseLedgerReceipt = () => true
  mockState.resumeFreshReleaseLedgerInitialization = async () => false
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /could not resume/,
  )

  // Fresh resume eligible -> true succeeds
  mockState.resumeFreshReleaseLedgerInitialization = async () => true
  await githubStore.createReleaseRecordStore({ repository: REPO, setup: true })

  // Unbound fresh pending receipt on existing branch throws
  mockState.hasPendingBoundFreshReleaseLedgerReceipt = () => false
  mockState.readInitializationReceipt = () => baseReceipt({ freshSetup: true })
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /not bound to its protection snapshot/,
  )

  // Non-fresh pending receipt with mismatched branch SHA throws
  mockState.readInitializationReceipt = () =>
    baseReceipt({ freshSetup: false, sha: OTHER_SHA })
  await assert.rejects(
    () =>
      githubStore.createReleaseRecordStore({ repository: REPO, setup: true }),
    /does not match the existing branch/,
  )

  // Non-fresh pending receipt with matching branch SHA completes
  const written: ReleaseLedgerInitializationReceipt[] = []
  mockState.readInitializationReceipt = () => baseReceipt({ freshSetup: false })
  mockState.writeInitializationReceipt = receipt => {
    written.push(receipt)
  }
  await githubStore.createReleaseRecordStore({ repository: REPO, setup: true })
  assert.equal(written.length, 1)
  assert.equal(written[0]?.state, 'completed')
  assert.equal(written[0]?.completedSha, GENESIS_SHA)
})

test('store.read and store.write enforce history integrity, conditional writes, and transitions', async t => {
  resetMocks(t)

  const identity = {
    registry: 'npm' as const,
    name: '@vowen/pkg',
    version: '1.2.3',
    sourceSha: SOURCE_SHA,
  }
  const otherIdentity = {
    registry: 'npm' as const,
    name: '@vowen/other',
    version: '1.2.3',
    sourceSha: SOURCE_SHA,
  }
  const initialRecord = reserveReleaseRecord(identity)
  const uploadingRecord = transitionReleaseRecord(initialRecord, 'uploading', {
    integrity: `sha1-${SOURCE_SHA}`,
  })
  const otherRecord = reserveReleaseRecord(otherIdentity)
  const targetPath = releaseRecordPath(identity)

  let commits: unknown[] = []
  let fileResponse: MockGithubResponse = { status: 404, data: {} }
  const putRequests: Array<{
    endpoint: string
    body: Record<string, unknown>
  }> = []

  mockState.releaseRecordList = async endpoint => {
    if (endpoint.includes('/rulesets')) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    return commits
  }
  mockState.releaseRecordRequest = async (endpoint, options) => {
    if (endpoint.includes('/rulesets/')) {
      return { status: 200, data: validRuleset() }
    }
    if (endpoint.endsWith(`/heads/${RELEASE_RECORD_BRANCH}`)) {
      return { status: 200, data: { object: { sha: GENESIS_SHA } } }
    }
    if (options?.method === 'PUT') {
      const body = options.body as Record<string, unknown>
      putRequests.push({ endpoint, body })
      const writtenRecord = JSON.parse(
        Buffer.from(String(body['content']), 'base64').toString('utf8'),
      ) as ReleaseRecord
      const newSha =
        writtenRecord.state === 'reserved' ? 'sha-reserved' : 'sha-uploading'
      commits = [commitEntry(writtenRecord), ...commits]
      fileResponse = {
        status: 200,
        data: {
          encoding: 'base64',
          content: body['content'],
          sha: newSha,
        },
      }
      return {
        status: 200,
        data: { content: { sha: newSha } },
      }
    }
    if (endpoint.includes(`/contents/${targetPath}`)) {
      return fileResponse
    }
    return { status: 404, data: {} }
  }

  const store = await githubStore.createReleaseRecordStore({ repository: REPO })

  // Empty history + 404 file -> undefined
  assert.equal(await store.read(identity), undefined)

  // Initial write succeeds
  const firstSnapshot = await store.write(initialRecord)
  assert.equal(firstSnapshot.sha, 'sha-reserved')
  assert.equal(putRequests[0]?.body['sha'], undefined)

  // Reading back returns normalized snapshot
  const readBack = await store.read(identity)
  assert.equal(readBack?.sha, 'sha-reserved')
  assert.deepEqual(readBack?.record, JSON.parse(JSON.stringify(initialRecord)))

  // Conditional write conflict when previous is omitted or stale
  await assert.rejects(
    () => store.write(initialRecord),
    /changed before its conditional write/,
  )
  await assert.rejects(
    () =>
      store.write(uploadingRecord, {
        record: initialRecord,
        sha: 'wrong-sha',
      }),
    /changed before its conditional write/,
  )

  // Successor write succeeds with previous.sha
  const secondSnapshot = await store.write(uploadingRecord, firstSnapshot)
  assert.equal(secondSnapshot.sha, 'sha-uploading')
  assert.equal(putRequests[1]?.body['sha'], 'sha-reserved')

  // History has different package identity
  commits = [commitEntry(otherRecord)]
  await assert.rejects(() => store.read(identity), /different package identity/)

  // History exists but file is 404
  commits = [commitEntry(initialRecord)]
  fileResponse = { status: 404, data: {} }
  await assert.rejects(
    () => store.read(identity),
    /missing but its history exists/,
  )

  // Invalid encoding
  fileResponse = {
    status: 200,
    data: { encoding: 'utf8', content: '{}', sha: 'x' },
  }
  await assert.rejects(
    () => store.read(identity),
    /content encoding is invalid/,
  )

  // File differs from latest history
  fileResponse = {
    status: 200,
    data: {
      encoding: 'base64',
      content: Buffer.from(JSON.stringify(uploadingRecord)).toString('base64'),
      sha: 'x',
    },
  }
  await assert.rejects(
    () => store.read(identity),
    /differs from its durable history/,
  )
})
