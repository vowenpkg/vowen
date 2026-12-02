import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { ReleaseLedgerInitializationReceipt } from '../../../../../.vowen/scripts/release/record/genesis.mts'
import type { GithubResponse } from '../../../../../.vowen/scripts/release/record/github-request.mts'
import { RELEASE_RECORD_BRANCH } from '../../../../../.vowen/scripts/release/record/model.mts'

interface FreshResumeMockState {
  destination: () => Promise<string> | string
  origin: () => Promise<string> | string
  pagesHandler: (endpoint: string) => Promise<unknown[]> | unknown[]
  pushHandler: (
    repository: string,
    sha: string,
    destination: string,
    options: unknown,
  ) => Promise<void> | void
  readReceipt: (
    repository: string,
    repositoryPath: string,
  ) => ReleaseLedgerInitializationReceipt | undefined
  requestHandler: (endpoint: string) => Promise<GithubResponse> | GithubResponse
  rootPath: string
  verifyLocalHandler: (
    repository: string,
    sha: string,
    repositoryPath: string,
  ) => Promise<void> | void
  verifyRecoveredCalls: Array<{ repository: string; sha: string; ref: unknown }>
  writtenReceipts: ReleaseLedgerInitializationReceipt[]
}

const MOCK_KEY = Symbol.for('vowen.test.releaseRecordFreshResumeMocks')

const mockState: FreshResumeMockState = {
  destination: () => 'https://github.com/owner/repo.git',
  origin: () => 'Owner/Repo',
  pagesHandler: () => [],
  pushHandler: () => {},
  readReceipt: () => undefined,
  requestHandler: () => ({ status: 404, data: {} }),
  rootPath: '/mock/repo',
  verifyLocalHandler: () => {},
  verifyRecoveredCalls: [],
  writtenReceipts: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fresh-resume-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordFreshResumeMocks')]
          export const rootPath = state.rootPath
        `,
      }
    }
    if (url === 'mock:fresh-resume-genesis') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordFreshResumeMocks')]
          export function readInitializationReceipt(repository, repositoryPath) {
            return state.readReceipt(repository, repositoryPath)
          }
          export function writeInitializationReceipt(receipt) {
            state.writtenReceipts.push(receipt)
          }
          export async function verifyLocalGenesis(repository, sha, repositoryPath) {
            return state.verifyLocalHandler(repository, sha, repositoryPath)
          }
          export async function pushReleaseLedgerGenesis(repository, sha, destination, options) {
            return state.pushHandler(repository, sha, destination, options)
          }
        `,
      }
    }
    if (url === 'mock:fresh-resume-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordFreshResumeMocks')]
          export async function releaseRecordRequest(endpoint) {
            return state.requestHandler(endpoint)
          }
          export async function resolveReleaseRecordRepository() {
            return state.origin()
          }
        `,
      }
    }
    if (url === 'mock:fresh-resume-recovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordFreshResumeMocks')]
          export async function readLedgerRecoveryPages(endpoint) {
            return state.pagesHandler(endpoint)
          }
          export async function resolveLedgerRecoveryDestination(repository) {
            return state.destination(repository)
          }
          export async function verifyRecoveredLedger(repository, sha, ref) {
            state.verifyRecoveredCalls.push({ repository, sha, ref })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL?.endsWith(
        '/.vowen/scripts/release/record/fresh-resume.mts',
      )
    ) {
      return nextResolve(specifier, context)
    }
    if (specifier === '../../registry/shared.mts') {
      return { shortCircuit: true, url: 'mock:fresh-resume-shared' }
    }
    if (specifier === './genesis.mts') {
      return { shortCircuit: true, url: 'mock:fresh-resume-genesis' }
    }
    if (specifier === './github-request.mts') {
      return { shortCircuit: true, url: 'mock:fresh-resume-github-request' }
    }
    if (specifier === './recovery.mts') {
      return { shortCircuit: true, url: 'mock:fresh-resume-recovery' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  hasPendingBoundFreshReleaseLedgerReceipt,
  resumeFreshReleaseLedgerInitialization,
} =
  await import('../../../../../.vowen/scripts/release/record/fresh-resume.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const REPO = 'Owner/Repo'
const LOWER_REPO = 'owner/repo'
const SHA_A = 'a'.repeat(40)
const CREATED_AT = '2026-01-01T00:00:00Z'
const RULESET_CREATED_AT = '2026-01-01T00:00:01Z'
const RULESET_ID = '42'

function pendingFreshReceipt(
  overrides: Partial<ReleaseLedgerInitializationReceipt> = {},
): ReleaseLedgerInitializationReceipt {
  return {
    repository: LOWER_REPO,
    ref: `refs/heads/${RELEASE_RECORD_BRANCH}`,
    sha: SHA_A,
    state: 'pending',
    createdAt: CREATED_AT,
    freshSetup: true,
    rulesetId: RULESET_ID,
    rulesetCreatedAt: RULESET_CREATED_AT,
    ...overrides,
  }
}

function validRuleset(canonicalRepository = 'Owner/Repo') {
  return {
    id: 42,
    name: RELEASE_RECORD_BRANCH,
    target: 'branch',
    source_type: 'Repository',
    source: canonicalRepository,
    enforcement: 'active',
    created_at: RULESET_CREATED_AT,
    conditions: {
      ref_name: {
        include: [`refs/heads/${RELEASE_RECORD_BRANCH}`],
        exclude: [],
      },
    },
    bypass_actors: [],
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'required_linear_history' },
    ],
  }
}

function setupHappyPathMocks(options: { initialRefStatus: 200 | 404 }): void {
  const receipt = pendingFreshReceipt()
  let pushed = options.initialRefStatus === 200
  mockState.writtenReceipts.length = 0
  mockState.verifyRecoveredCalls.length = 0
  mockState.origin = () => REPO
  mockState.destination = () => 'https://github.com/owner/repo.git'
  mockState.readReceipt = () => receipt
  mockState.verifyLocalHandler = () => {}
  mockState.pushHandler = () => {
    pushed = true
  }
  mockState.pagesHandler = endpoint => {
    if (endpoint === `repos/${LOWER_REPO}/rulesets`) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    if (endpoint === `repos/${LOWER_REPO}/rulesets/${RULESET_ID}/history`) {
      return [{ version_id: 1 }]
    }
    throw new Error(`Unexpected pages endpoint: ${endpoint}`)
  }
  mockState.requestHandler = endpoint => {
    if (endpoint === `repos/${LOWER_REPO}`) {
      return { status: 200, data: { full_name: REPO } }
    }
    if (endpoint === `repos/${LOWER_REPO}/rulesets/${RULESET_ID}`) {
      return { status: 200, data: validRuleset(REPO) }
    }
    if (
      endpoint === `repos/${LOWER_REPO}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
    ) {
      return pushed
        ? { status: 200, data: { object: { sha: SHA_A } } }
        : { status: 404, data: {} }
    }
    throw new Error(`Unexpected request endpoint: ${endpoint}`)
  }
}

test('hasPendingBoundFreshReleaseLedgerReceipt only accepts pending fresh receipts bound to a ruleset', () => {
  assert.equal(hasPendingBoundFreshReleaseLedgerReceipt(undefined), false)
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(pendingFreshReceipt()),
    true,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({ state: 'completed' }),
    ),
    false,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({ freshSetup: false }),
    ),
    false,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({ completedSha: SHA_A }),
    ),
    false,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({
        recovery: {
          recordedAt: CREATED_AT,
          evidence: {} as never,
        },
      }),
    ),
    false,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({ rulesetId: '' }),
    ),
    false,
  )
  assert.equal(
    hasPendingBoundFreshReleaseLedgerReceipt(
      pendingFreshReceipt({ rulesetCreatedAt: undefined }),
    ),
    false,
  )
})

test('resumeFreshReleaseLedgerInitialization returns false when receipt is ineligible and rejects mismatched origin', async () => {
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.readReceipt = () => undefined
  assert.equal(await resumeFreshReleaseLedgerInitialization(REPO), false)

  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.origin = () => 'Other/Repo'
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger origin differs from its receipt.',
  })
})

test('resumeFreshReleaseLedgerInitialization completes when branch already exists (200) or after pushing (404)', async () => {
  setupHappyPathMocks({ initialRefStatus: 200 })
  let pushCalled = false
  mockState.pushHandler = () => {
    pushCalled = true
  }
  assert.equal(await resumeFreshReleaseLedgerInitialization(REPO), true)
  assert.equal(pushCalled, false)
  assert.equal(mockState.verifyRecoveredCalls.length, 1)
  assert.equal(mockState.writtenReceipts.length, 1)
  assert.equal(mockState.writtenReceipts[0]?.state, 'completed')
  assert.equal(mockState.writtenReceipts[0]?.completedSha, SHA_A)

  setupHappyPathMocks({ initialRefStatus: 404 })
  let pushedArgs: unknown[] | undefined
  mockState.pushHandler = (repo, sha, dest, opts) => {
    pushedArgs = [repo, sha, dest, opts]
    // Simulate branch creation on remote
    const prevReq = mockState.requestHandler
    mockState.requestHandler = endpoint => {
      if (
        endpoint ===
        `repos/${LOWER_REPO}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
      ) {
        return { status: 200, data: { object: { sha: SHA_A } } }
      }
      return prevReq(endpoint)
    }
  }
  assert.equal(await resumeFreshReleaseLedgerInitialization(REPO), true)
  assert.deepEqual(pushedArgs, [
    LOWER_REPO,
    SHA_A,
    'https://github.com/owner/repo.git',
    { repositoryPath: '/mock/repo' },
  ])
  assert.equal(mockState.writtenReceipts.length, 1)
  assert.equal(mockState.writtenReceipts[0]?.completedSha, SHA_A)
})

test('resumeFreshReleaseLedgerInitialization handles push race recovery and push errors', async () => {
  // Push fails because remote ref was created concurrently -> recovers from 200 ref
  setupHappyPathMocks({ initialRefStatus: 404 })
  let raced = false
  mockState.pushHandler = () => {
    raced = true
    throw new Error('push rejected')
  }
  const origReq = mockState.requestHandler
  mockState.requestHandler = endpoint => {
    if (
      raced &&
      endpoint === `repos/${LOWER_REPO}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
    ) {
      return { status: 200, data: { object: { sha: SHA_A } } }
    }
    return origReq(endpoint)
  }
  assert.equal(await resumeFreshReleaseLedgerInitialization(REPO), true)

  // Push fails and remote ref is still 404 -> rethrows original error
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.pushHandler = () => {
    throw new Error('network timeout')
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'network timeout',
  })

  // Push succeeds, but ref read still returns 404 -> missing after creation
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.pushHandler = () => {
    // does not create ref
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger ref is missing after creation.',
  })
})

test('resumeFreshReleaseLedgerInitialization validates protection snapshot and ref integrity', async () => {
  // Repository endpoint non-200
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.requestHandler = () => ({ status: 404, data: {} })
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger repository identity is invalid.',
  })

  // Repository full_name empty string -> stringValue throws
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}`
      ? { status: 200, data: { full_name: '' } }
      : { status: 200, data: {} }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Release ledger resume received an invalid string.',
  })

  // Repository full_name mismatch
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}`
      ? { status: 200, data: { full_name: 'Other/Repo' } }
      : { status: 200, data: {} }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger repository identity is invalid.',
  })

  // Ruleset listing mismatch
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.pagesHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}/rulesets`
      ? [{ id: 99, name: RELEASE_RECORD_BRANCH }]
      : []
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message:
      'Fresh release ledger receipt does not match one protected ruleset.',
  })

  // Ruleset detail non-200
  setupHappyPathMocks({ initialRefStatus: 404 })
  const baseReq = mockState.requestHandler
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}/rulesets/${RULESET_ID}`
      ? { status: 404, data: {} }
      : baseReq(endpoint)
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger ruleset is unavailable.',
  })

  // Ruleset detail differs from receipt (created_at before receipt.createdAt or mismatched)
  setupHappyPathMocks({ initialRefStatus: 404 })
  const baseReq2 = mockState.requestHandler
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}/rulesets/${RULESET_ID}`
      ? {
          status: 200,
          data: {
            ...validRuleset(REPO),
            created_at: '2025-12-31T23:59:59Z',
          },
        }
      : baseReq2(endpoint)
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message:
      'Fresh release ledger protection differs from its initialization receipt.',
  })

  // History length !== 1
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.pagesHandler = endpoint => {
    if (endpoint === `repos/${LOWER_REPO}/rulesets`) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    return [{ version_id: 1 }, { version_id: 2 }]
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger protection does not have one version.',
  })

  // History invalid version_id
  setupHappyPathMocks({ initialRefStatus: 404 })
  mockState.pagesHandler = endpoint => {
    if (endpoint === `repos/${LOWER_REPO}/rulesets`) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    return [{ version_id: 0 }]
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger protection history is invalid.',
  })

  // Ref returns unexpected status (e.g., 500)
  setupHappyPathMocks({ initialRefStatus: 404 })
  const baseReq3 = mockState.requestHandler
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
      ? { status: 500, data: {} }
      : baseReq3(endpoint)
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger ref could not be verified.',
  })

  // Existing ref sha mismatch
  setupHappyPathMocks({ initialRefStatus: 200 })
  const baseReq4 = mockState.requestHandler
  mockState.requestHandler = endpoint =>
    endpoint === `repos/${LOWER_REPO}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
      ? { status: 200, data: { object: { sha: 'b'.repeat(40) } } }
      : baseReq4(endpoint)
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message:
      'Fresh release ledger ref does not match its signed genesis receipt.',
  })
})

test('resumeFreshReleaseLedgerInitialization detects concurrent changes to receipt, protection, and destination', async () => {
  // Receipt changes mid-flight
  setupHappyPathMocks({ initialRefStatus: 404 })
  let receiptReads = 0
  mockState.readReceipt = () => {
    receiptReads += 1
    return receiptReads === 1
      ? pendingFreshReceipt()
      : pendingFreshReceipt({ sha: 'c'.repeat(40) })
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger initialization receipt changed.',
  })

  // Protection changes mid-flight
  setupHappyPathMocks({ initialRefStatus: 404 })
  let historyReads = 0
  mockState.pagesHandler = endpoint => {
    if (endpoint === `repos/${LOWER_REPO}/rulesets`) {
      return [{ id: 42, name: RELEASE_RECORD_BRANCH }]
    }
    historyReads += 1
    return [{ version_id: historyReads === 1 ? 1 : 2 }]
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger protection changed during resume.',
  })

  // Destination / origin changes mid-flight
  setupHappyPathMocks({ initialRefStatus: 404 })
  let destReads = 0
  mockState.destination = () => {
    destReads += 1
    return destReads === 1
      ? 'https://github.com/owner/repo.git'
      : 'https://github.com/other/repo.git'
  }
  await assert.rejects(() => resumeFreshReleaseLedgerInitialization(REPO), {
    message: 'Fresh release ledger origin changed during resume.',
  })
})
