import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const ZERO_SHA = '0'.repeat(40)
const CANDIDATE_SHA = 'a'.repeat(40)
const LEDGER_REF = 'refs/heads/vowen-release-ledger'
const MOCK_KEY = Symbol.for('vowen.test.releaseLedgerMocks')

interface MockReceipt {
  freshSetup: boolean
  ref: string
  sha: string
  state: 'completed' | 'pending'
}

interface ReleaseLedgerMockState {
  readCalls: Array<{ repository: string; repositoryPath: string }>
  readInitializationReceipt: (
    repository: string,
    repositoryPath: string,
  ) => MockReceipt | undefined
  verifyCalls: Array<{
    repository: string
    repositoryPath: string
    sha: string
  }>
  verifyLocalGenesis: (
    repository: string,
    sha: string,
    repositoryPath: string,
  ) => Promise<void>
}

const mockState: ReleaseLedgerMockState = {
  readCalls: [],
  readInitializationReceipt: () => undefined,
  verifyCalls: [],
  verifyLocalGenesis: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-ledger-genesis') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseLedgerMocks')]
          export function readInitializationReceipt(repository, repositoryPath) {
            state.readCalls.push({ repository, repositoryPath })
            return state.readInitializationReceipt(repository, repositoryPath)
          }
          export async function verifyLocalGenesis(repository, sha, repositoryPath) {
            state.verifyCalls.push({ repository, sha, repositoryPath })
            return state.verifyLocalGenesis(repository, sha, repositoryPath)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/template/base/universal/.git-hooks/_shared/push/release-ledger.mts',
      ) &&
      specifier ===
        '../../../../../../.vowen/scripts/release/record/genesis.mts'
    ) {
      return { shortCircuit: true, url: 'mock:release-ledger-genesis' }
    }
    return nextResolve(specifier, context)
  },
})

const { verifyReleaseLedgerGenesisPush } =
  await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/release-ledger.mts')

function resetMocks(): void {
  mockState.readCalls.length = 0
  mockState.verifyCalls.length = 0
  mockState.readInitializationReceipt = () => undefined
  mockState.verifyLocalGenesis = async () => undefined
}

test('verifyReleaseLedgerGenesisPush rejects non-single-line and malformed ref updates', async () => {
  resetMocks()
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [
        `refs/heads/vowen-release-ledger ${CANDIDATE_SHA} ${LEDGER_REF} ${ZERO_SHA}`,
        `refs/heads/main ${CANDIDATE_SHA} refs/heads/main ${ZERO_SHA}`,
      ],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [`refs/heads/vowen-release-ledger ${CANDIDATE_SHA} ${LEDGER_REF}`],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [`refs/heads/main ${CANDIDATE_SHA} refs/heads/main ${ZERO_SHA}`],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [
        `refs/heads/vowen-release-ledger ${CANDIDATE_SHA} ${LEDGER_REF} ${'1'.repeat(40)}`,
      ],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(mockState.readCalls.length, 0)
})

test('verifyReleaseLedgerGenesisPush rejects non-GitHub destinations', async () => {
  resetMocks()
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [
        `refs/heads/vowen-release-ledger ${CANDIDATE_SHA} ${LEDGER_REF} ${ZERO_SHA}`,
      ],
      'https://example.com/acme/widget.git',
      '/tmp/repo',
    ),
    false,
  )
  assert.equal(mockState.readCalls.length, 0)
})

test('verifyReleaseLedgerGenesisPush rejects missing or mismatched initialization receipts', async () => {
  const validLine = `  ${LEDGER_REF} ${CANDIDATE_SHA} ${LEDGER_REF} ${ZERO_SHA}  `
  const cases: Array<MockReceipt | undefined> = [
    undefined,
    {
      freshSetup: true,
      ref: LEDGER_REF,
      sha: CANDIDATE_SHA,
      state: 'completed',
    },
    {
      freshSetup: true,
      ref: LEDGER_REF,
      sha: 'b'.repeat(40),
      state: 'pending',
    },
    {
      freshSetup: true,
      ref: 'refs/heads/other',
      sha: CANDIDATE_SHA,
      state: 'pending',
    },
    {
      freshSetup: false,
      ref: LEDGER_REF,
      sha: CANDIDATE_SHA,
      state: 'pending',
    },
  ]
  for (const receipt of cases) {
    resetMocks()
    mockState.readInitializationReceipt = () => receipt
    assert.equal(
      await verifyReleaseLedgerGenesisPush(
        [validLine],
        'git@github.com:acme/widget.git',
        '/tmp/repo',
      ),
      false,
    )
    assert.deepEqual(mockState.readCalls, [
      { repository: 'acme/widget', repositoryPath: '/tmp/repo' },
    ])
    assert.equal(mockState.verifyCalls.length, 0)
  }
})

test('verifyReleaseLedgerGenesisPush verifies local genesis and returns true on valid receipt', async () => {
  resetMocks()
  mockState.readInitializationReceipt = () => ({
    freshSetup: true,
    ref: LEDGER_REF,
    sha: CANDIDATE_SHA,
    state: 'pending',
  })
  assert.equal(
    await verifyReleaseLedgerGenesisPush(
      [`${LEDGER_REF} ${CANDIDATE_SHA} ${LEDGER_REF} ${ZERO_SHA}`],
      'https://github.com/acme/widget.git',
      '/tmp/repo',
    ),
    true,
  )
  assert.deepEqual(mockState.verifyCalls, [
    {
      repository: 'acme/widget',
      repositoryPath: '/tmp/repo',
      sha: CANDIDATE_SHA,
    },
  ])
})

test('verifyReleaseLedgerGenesisPush propagates verifyLocalGenesis errors', async () => {
  resetMocks()
  mockState.readInitializationReceipt = () => ({
    freshSetup: true,
    ref: LEDGER_REF,
    sha: CANDIDATE_SHA,
    state: 'pending',
  })
  mockState.verifyLocalGenesis = async () => {
    throw new Error('bad genesis commit')
  }
  await assert.rejects(
    verifyReleaseLedgerGenesisPush(
      [`${LEDGER_REF} ${CANDIDATE_SHA} ${LEDGER_REF} ${ZERO_SHA}`],
      'https://github.com/acme/widget',
      '/tmp/repo',
    ),
    /bad genesis commit/,
  )
})
