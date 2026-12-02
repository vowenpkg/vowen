import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { BrowseTask } from '../../../../../../.vowen/scripts/browser/browse/task.mts'
import {
  normalizeCratesCredentialNames,
  type CratesBrowserCredentialInput,
} from '../../../../../../.vowen/scripts/registry/cargo/browser/store.mts'

interface BrowseMockState {
  invalidateCalls: Array<
    Pick<CratesBrowserCredentialInput, 'tokenId' | 'crates' | 'account'>
  >
  invalidateImpl: (
    input: Pick<CratesBrowserCredentialInput, 'tokenId' | 'crates' | 'account'>,
  ) => Promise<void>
  normalizeCratesCredentialNames: typeof normalizeCratesCredentialNames
  storeCalls: CratesBrowserCredentialInput[]
  storeImpl: (input: CratesBrowserCredentialInput) => Promise<void>
}

const MOCK_KEY = Symbol.for('vowen.test.cargoBrowserBrowseMocks')
const mockState: BrowseMockState = {
  invalidateCalls: [],
  invalidateImpl: async () => undefined,
  normalizeCratesCredentialNames,
  storeCalls: [],
  storeImpl: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-browse-validation') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBrowserBrowseMocks')]
          export async function storeCratesBrowserCredential(input) {
            state.storeCalls.push({ ...input, crates: [...input.crates] })
            return await state.storeImpl(input)
          }
        `,
      }
    }
    if (url === 'mock:cargo-browse-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoBrowserBrowseMocks')]
          export function normalizeCratesCredentialNames(crates) {
            return state.normalizeCratesCredentialNames(crates)
          }
          export async function invalidateCratesBrowserCredential(input) {
            state.invalidateCalls.push(input)
            return await state.invalidateImpl(input)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/cargo/browser/browse.mts',
      )
    ) {
      if (specifier === './validation.mts') {
        return { shortCircuit: true, url: 'mock:cargo-browse-validation' }
      }
      if (specifier === './store.mts') {
        return { shortCircuit: true, url: 'mock:cargo-browse-store' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  configureTrustedPublisherInPage,
  cratesPage,
  handoffForCratesSignIn,
  issueAndStoreCratesToken,
} =
  await import('../../../../../../.vowen/scripts/registry/cargo/browser/browse.mts')

test.after(() => {
  hooks.deregister()
})

function resetMockState(): void {
  mockState.invalidateCalls = []
  mockState.invalidateImpl = async () => undefined
  mockState.storeCalls = []
  mockState.storeImpl = async () => undefined
}

function sealToken(
  publicKeyBase64: string,
  label: string,
  token: string,
): string {
  const der = Buffer.from(publicKeyBase64, 'base64')
  const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' })
  return crypto
    .publicEncrypt(
      {
        key,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
        oaepLabel: Buffer.from(label),
      },
      Buffer.from(token),
    )
    .toString('base64')
}

function createTask(
  callImpl: (tool: string, args?: Record<string, unknown>) => Promise<unknown>,
  handoffImpl: (
    reason: string,
    timeoutMs?: number,
  ) => Promise<unknown> = async () => ({
    outcome: 'continued',
  }),
): BrowseTask {
  return {
    tabId: 1,
    call: callImpl as BrowseTask['call'],
    close: async () => undefined,
    handoff: handoffImpl,
    navigate: async () => undefined,
  }
}

test('cratesPage and handoffForCratesSignIn delegate to BrowseTask', async () => {
  const evalCalls: Array<{ tool: string; args?: Record<string, unknown> }> = []
  const handoffCalls: Array<{ reason: string; timeoutMs?: number }> = []
  const task = createTask(
    async (tool, args) => {
      evalCalls.push({ tool, args })
      return {
        origin: 'https://crates.io',
        tokenPage: true,
        challenge: 'token',
      }
    },
    async (reason, timeoutMs) => {
      handoffCalls.push({ reason, timeoutMs })
      return { outcome: 'continued' }
    },
  )

  const page = await cratesPage(task)
  assert.deepEqual(page, {
    origin: 'https://crates.io',
    tokenPage: true,
    challenge: 'token',
  })
  assert.equal(evalCalls.length, 1)
  assert.equal(evalCalls[0]?.tool, 'eval')

  const outcome = await handoffForCratesSignIn(task, 1234)
  assert.equal(outcome, 'continued')
  assert.equal(handoffCalls.length, 1)
  assert.equal(handoffCalls[0]?.timeoutMs, 1234)
})

test('issueAndStoreCratesToken rejects invalid crates, unsafe expiry, wrong page, and bad envelopes', async t => {
  resetMockState()
  const task = createTask(async () => ({}))

  assert.equal(await issueAndStoreCratesToken(task, []), false)
  assert.equal(await issueAndStoreCratesToken(task, ['1bad']), false)

  {
    const nowMock = t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER)
    try {
      assert.equal(await issueAndStoreCratesToken(task, ['alpha']), false)
    } finally {
      nowMock.mock.restore()
    }
  }

  const wrongOriginTask = createTask(async () => ({
    origin: 'https://github.com',
    tokenPage: true,
  }))
  assert.equal(
    await issueAndStoreCratesToken(wrongOriginTask, ['alpha']),
    false,
  )

  const wrongPathTask = createTask(async () => ({
    origin: 'https://crates.io',
    tokenPage: false,
  }))
  assert.equal(await issueAndStoreCratesToken(wrongPathTask, ['alpha']), false)

  const badEnvelopeTask = createTask(async (_tool, args) => {
    if (!args?.['arg']) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    return { state: 'failed' }
  })
  assert.equal(
    await issueAndStoreCratesToken(badEnvelopeTask, ['alpha']),
    false,
  )
})

test('issueAndStoreCratesToken stores decrypted token and commits lease', async () => {
  resetMockState()
  const token = `cio${'z'.repeat(24)}`
  let evalIndex = 0

  const task = createTask(async (_tool, args) => {
    evalIndex += 1
    if (evalIndex === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (evalIndex === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 42,
        sealedToken: sealToken(input.publicKey, input.label, token),
      }
    }
    return true
  })

  const ok = await issueAndStoreCratesToken(task, ['alpha', 'beta'])
  assert.equal(ok, true)
  assert.equal(mockState.storeCalls.length, 1)
  assert.equal(mockState.storeCalls[0]?.token, token)
  assert.equal(mockState.storeCalls[0]?.tokenId, 42)
  assert.equal(mockState.storeCalls[0]?.account, 'octocat')
  assert.deepEqual(mockState.storeCalls[0]?.crates, ['alpha', 'beta'])
  assert.equal(mockState.invalidateCalls.length, 0)
})

test('issueAndStoreCratesToken revokes and invalidates on decrypt, format, or store failures', async () => {
  // Case 1: invalid decrypted token format -> revoked & invalidated -> false
  resetMockState()
  let step = 0
  const badTokenTask = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 7,
        sealedToken: sealToken(input.publicKey, input.label, 'not-cio'),
      }
    }
    return true
  })
  assert.equal(await issueAndStoreCratesToken(badTokenTask, ['alpha']), false)
  assert.equal(mockState.invalidateCalls.length, 1)
  assert.equal(mockState.invalidateCalls[0]?.tokenId, 7)

  // Case 2: store throws and DELETE eval rejects -> throws cleanup error
  resetMockState()
  mockState.storeImpl = async () => {
    throw new Error('keychain down')
  }
  step = 0
  const revokeFailTask = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 8,
        sealedToken: sealToken(
          input.publicKey,
          input.label,
          `cio${'a'.repeat(24)}`,
        ),
      }
    }
    throw new Error('eval failed')
  })
  await assert.rejects(
    () => issueAndStoreCratesToken(revokeFailTask, ['alpha']),
    /Crates credential cleanup could not be verified/,
  )

  // Case 3: store throws, DELETE succeeds, invalidate rejects -> throws cleanup error
  resetMockState()
  mockState.storeImpl = async () => {
    throw new Error('store failed')
  }
  mockState.invalidateImpl = async () => {
    throw new Error('invalidate failed')
  }
  step = 0
  const invalidateFailTask = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 9,
        sealedToken: 'corrupt-base64',
      }
    }
    return true
  })
  await assert.rejects(
    () => issueAndStoreCratesToken(invalidateFailTask, ['alpha']),
    /Crates credential cleanup could not be verified/,
  )
})

test('issueAndStoreCratesToken handles failed lease commit cleanup', async () => {
  // Case 1: commit returns false, cleanup succeeds -> returns false
  resetMockState()
  let step = 0
  const commitFalseOkCleanup = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 11,
        sealedToken: sealToken(
          input.publicKey,
          input.label,
          `cio${'b'.repeat(24)}`,
        ),
      }
    }
    if (step === 3) {
      return false
    }
    return true
  })
  assert.equal(
    await issueAndStoreCratesToken(commitFalseOkCleanup, ['alpha']),
    false,
  )
  assert.equal(mockState.invalidateCalls.length, 1)

  // Case 2: commit returns false and DELETE rejects -> throws cleanup error
  resetMockState()
  step = 0
  const commitFalseBadRevoke = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 12,
        sealedToken: sealToken(
          input.publicKey,
          input.label,
          `cio${'c'.repeat(24)}`,
        ),
      }
    }
    if (step === 3) {
      return false
    }
    throw new Error('delete eval failed')
  })
  await assert.rejects(
    () => issueAndStoreCratesToken(commitFalseBadRevoke, ['alpha']),
    /Crates credential cleanup could not be verified/,
  )

  // Case 3: commit returns false, DELETE returns true, invalidate rejects -> throws cleanup error
  resetMockState()
  mockState.invalidateImpl = async () => {
    throw new Error('invalidate failed')
  }
  step = 0
  const commitFalseBadInvalidate = createTask(async (_tool, args) => {
    step += 1
    if (step === 1) {
      return { origin: 'https://crates.io', tokenPage: true }
    }
    if (step === 2) {
      const input = args?.['arg'] as {
        publicKey: string
        label: string
        expiresAt: string
        crates: string[]
      }
      return {
        state: 'sealed',
        label: input.label,
        origin: 'https://crates.io',
        expiresAt: input.expiresAt,
        crates: input.crates,
        account: 'octocat',
        tokenId: 13,
        sealedToken: sealToken(
          input.publicKey,
          input.label,
          `cio${'d'.repeat(24)}`,
        ),
      }
    }
    if (step === 3) {
      return false
    }
    return true
  })
  await assert.rejects(
    () => issueAndStoreCratesToken(commitFalseBadInvalidate, ['alpha']),
    /Crates credential cleanup could not be verified/,
  )
})

test('configureTrustedPublisherInPage validates inputs and inspects page state', async () => {
  const validInput = {
    crate: 'vowen',
    environmentName: 'publish:cargo',
    repositoryName: 'vowen',
    repositoryOwner: 'example-org',
    workflowFilename: 'publish-cargo.yml',
  }

  const unusedTask = createTask(async () => {
    throw new Error('should not evaluate for invalid input')
  })

  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      crate: '1bad',
    }),
    false,
  )
  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      repositoryName: 'bad/repo',
    }),
    false,
  )
  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      workflowFilename: 'bad/workflow.yml',
    }),
    false,
  )
  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      environmentName: 'e'.repeat(101),
    }),
    false,
  )
  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      environmentName: 'bad\u0001env',
    }),
    false,
  )
  assert.equal(
    await configureTrustedPublisherInPage(unusedTask, {
      ...validInput,
      repositoryOwner: 'bad owner',
    }),
    false,
  )

  const okTask = createTask(async () => ({ state: 'configured' }))
  assert.equal(await configureTrustedPublisherInPage(okTask, validInput), true)

  const failTask = createTask(async () => ({ state: 'failed' }))
  assert.equal(
    await configureTrustedPublisherInPage(failTask, validInput),
    false,
  )
})
