import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CRATES_CREDENTIAL_LIFETIME_MS,
  type CratesBrowserCredentialInput,
  type CratesCredentialEnvelope,
} from '../../../../../../.vowen/scripts/registry/cargo/browser/store.mts'
import { storeCratesBrowserCredential } from '../../../../../../.vowen/scripts/registry/cargo/browser/validation.mts'

const NOW = 1_750_000_000_000

function makeInput(
  overrides: Partial<CratesBrowserCredentialInput> = {},
): CratesBrowserCredentialInput {
  return {
    token: 'cio_valid_token_123',
    tokenId: 7,
    account: 'octocat',
    crates: ['zeta', 'alpha'],
    expiresAt: new Date(NOW + 60_000).toISOString(),
    ...overrides,
  }
}

test('storeCratesBrowserCredential verifies each crate and persists normalized envelope', async () => {
  const verifiedCalls: Array<{ crate: string; token: string }> = []
  let persisted: CratesCredentialEnvelope | undefined

  await storeCratesBrowserCredential(makeInput(), {
    now: () => NOW,
    list: async (crate, token) => {
      verifiedCalls.push({ crate, token })
      return []
    },
    persist: async envelope => {
      persisted = envelope
    },
  })

  assert.deepEqual(verifiedCalls, [
    { crate: 'alpha', token: 'cio_valid_token_123' },
    { crate: 'zeta', token: 'cio_valid_token_123' },
  ])
  assert.deepEqual(persisted, {
    schemaVersion: 1,
    token: 'cio_valid_token_123',
    tokenId: 7,
    account: 'octocat',
    crates: ['alpha', 'zeta'],
    permissions: ['trusted-publishing'],
    createdAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString(),
  })
})

test('storeCratesBrowserCredential defaults now to Date.now and rejects invalid inputs', async () => {
  const liveNow = Date.now()
  let persisted: CratesCredentialEnvelope | undefined
  await storeCratesBrowserCredential(
    makeInput({ expiresAt: new Date(liveNow + 60_000).toISOString() }),
    {
      list: async () => [],
      persist: async envelope => {
        persisted = envelope
      },
    },
  )
  assert.ok(persisted)

  await assert.rejects(
    () =>
      storeCratesBrowserCredential(makeInput({ crates: [] }), {
        now: () => NOW,
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_INTENT_INVALID',
  )

  await assert.rejects(
    () =>
      storeCratesBrowserCredential(
        makeInput({
          expiresAt: new Date(
            NOW + CRATES_CREDENTIAL_LIFETIME_MS + 1,
          ).toISOString(),
        }),
        { now: () => NOW },
      ),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_CREDENTIAL_INVALID',
  )
})

test('storeCratesBrowserCredential rejects expired credentials if Date.parse drops to now or earlier', async t => {
  let parseCount = 0
  t.mock.method(Date, 'parse', (value: string) => {
    parseCount += 1
    if (parseCount === 1) {
      return NOW
    }
    if (parseCount === 2) {
      return NOW + 1000
    }
    assert.equal(value, new Date(NOW + 1000).toISOString())
    return NOW
  })

  await assert.rejects(
    () =>
      storeCratesBrowserCredential(
        makeInput({ expiresAt: new Date(NOW + 1000).toISOString() }),
        { now: () => NOW },
      ),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_CREDENTIAL_EXPIRED',
  )
})

test('storeCratesBrowserCredential wraps verification and persistence errors as CRATES_CREDENTIAL_STORAGE_FAILED', async () => {
  await assert.rejects(
    () =>
      storeCratesBrowserCredential(makeInput(), {
        now: () => NOW,
        list: async () => {
          throw new Error('network failed')
        },
        persist: async () => {},
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_CREDENTIAL_STORAGE_FAILED',
  )

  await assert.rejects(
    () =>
      storeCratesBrowserCredential(makeInput(), {
        now: () => NOW,
        list: async () => [],
        persist: async () => {
          throw new Error('keychain failed')
        },
      }),
    (error: Error & { code?: string }) =>
      error.code === 'CRATES_CREDENTIAL_STORAGE_FAILED',
  )
})
