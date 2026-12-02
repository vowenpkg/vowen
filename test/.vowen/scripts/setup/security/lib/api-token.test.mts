import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SecretResolver } from '../../../../../../.vowen/scripts/auth/resolvers.mts'

interface ApiTokenMockState {
  env: Record<string, string | undefined> | undefined
  resolveCalls: Array<Record<string, unknown>>
  resolveHandler: (options: Record<string, unknown>) => Promise<{
    reason?: string | undefined
    source?: string | undefined
    token?: string | undefined
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.setupApiTokenMocks')
const mockState: ApiTokenMockState = {
  env: {},
  resolveCalls: [],
  resolveHandler: async () => ({}),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const apiTokenUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/api-token.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:api-token-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupApiTokenMocks')]
          export function safeProcessEnv() {
            return state.env
          }
        `,
      }
    }
    if (url === 'mock:api-token-resolve') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupApiTokenMocks')]
          export async function resolveVowenApiToken(options) {
            state.resolveCalls.push(options)
            return await state.resolveHandler(options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === apiTokenUrl) {
      if (specifier === '../../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:api-token-safe-env' }
      }
      if (specifier === '../../../auth/socket/token.mts') {
        return { shortCircuit: true, url: 'mock:api-token-resolve' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  clearApiTokenMemo,
  findApiToken,
  probeApiTokenResolution,
  propagateToEnv,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/api-token.mts')

describe('api-token.mts', () => {
  it('probes environment aliases and rejects invalid tokens', async () => {
    mockState.env = { SOCKET_API_TOKEN: 'vowen_tok_123' }
    assert.deepEqual(await probeApiTokenResolution(), {
      source: 'env',
      token: 'vowen_tok_123',
    })

    mockState.env = undefined
    assert.deepEqual(await probeApiTokenResolution(), {
      source: undefined,
      token: undefined,
    })

    assert.deepEqual(
      await probeApiTokenResolution({ SOCKET_API_TOKEN: 'bad token' }),
      { source: undefined, token: undefined },
    )
    assert.deepEqual(
      await probeApiTokenResolution({ SOCKET_API_KEY: 'key_abc_123' }),
      { source: 'env', token: 'key_abc_123' },
    )
    assert.deepEqual(await probeApiTokenResolution({}), {
      source: undefined,
      token: undefined,
    })
  })

  it('memoizes findApiToken, clears memo on error, and resolves across sources', async () => {
    clearApiTokenMemo()
    mockState.env = { SOCKET_API_TOKEN: 'env_token_1' }
    mockState.resolveCalls = []
    const envHit = await findApiToken()
    assert.deepEqual(envHit, { source: 'env', token: 'env_token_1' })
    assert.equal(mockState.resolveCalls.length, 0)

    // Second call uses memoized promise even if env changes.
    mockState.env = {}
    assert.deepEqual(await findApiToken(), {
      source: 'env',
      token: 'env_token_1',
    })

    // Keychain hit short-circuits resolveVowenApiToken.
    clearApiTokenMemo()
    assert.deepEqual(
      await findApiToken({ readKeychain: async () => 'keychain_tok_1' }),
      { source: 'keychain', token: 'keychain_tok_1' },
    )
    assert.equal(mockState.resolveCalls.length, 0)

    // Keychain error sets allowKeychain = false and forwards secretResolvers.
    clearApiTokenMemo()
    const customResolvers: readonly SecretResolver[] = []
    mockState.resolveHandler = async () => ({
      source: 'one-password',
      token: 'op_tok_1',
    })
    assert.deepEqual(
      await findApiToken({
        readKeychain: async () => {
          throw new Error('keychain locked')
        },
        secretResolvers: customResolvers,
      }),
      { source: 'one-password', token: 'op_tok_1' },
    )
    assert.equal(mockState.resolveCalls[0]?.['allowKeychain'], false)
    assert.equal(
      mockState.resolveCalls[0]?.['secretResolvers'],
      customResolvers,
    )

    // Maps every VowenTokenResolution source variant.
    const sourceCases: Array<
      [string | undefined, string | undefined, string | undefined]
    > = [
      ['environment', 'tok_e', 'env'],
      ['one-password', 'tok_o', 'one-password'],
      ['secret-manager', 'tok_s', 'secret-manager'],
      ['managed-keychain', 'tok_k', 'keychain'],
      [undefined, undefined, undefined],
    ]
    for (const [rawSource, token, expectedSource] of sourceCases) {
      clearApiTokenMemo()
      mockState.resolveHandler = async () => ({ source: rawSource, token })
      assert.deepEqual(
        await findApiToken({ readKeychain: async () => undefined }),
        { source: expectedSource, token },
      )
    }

    // Rejection clears memo only if still pending.
    clearApiTokenMemo()
    mockState.resolveHandler = async () => {
      throw new Error('resolver failed')
    }
    await assert.rejects(
      () => findApiToken({ readKeychain: async () => undefined }),
      /resolver failed/,
    )
    mockState.resolveHandler = async () => ({
      source: 'secret-manager',
      token: 'recovered_tok',
    })
    assert.deepEqual(
      await findApiToken({ readKeychain: async () => undefined }),
      { source: 'secret-manager', token: 'recovered_tok' },
    )

    // If clearApiTokenMemo is called mid-flight before rejection, a new call is unaffected.
    clearApiTokenMemo()
    mockState.resolveHandler = async () => {
      clearApiTokenMemo()
      throw new Error('stale rejection')
    }
    await assert.rejects(
      () => findApiToken({ readKeychain: async () => undefined }),
      /stale rejection/,
    )
  })

  it('propagates tokens to missing environment aliases only', () => {
    mockState.env = undefined
    propagateToEnv('tok_unused')

    const targetEnv: Record<string, string | undefined> = {
      SOCKET_API_KEY: 'existing_key',
    }
    mockState.env = targetEnv
    propagateToEnv('new_tok')
    assert.equal(targetEnv['SOCKET_API_TOKEN'], 'new_tok')
    assert.equal(targetEnv['SOCKET_API_KEY'], 'existing_key')

    const emptyEnv: Record<string, string | undefined> = {}
    mockState.env = emptyEnv
    propagateToEnv('both_tok')
    assert.equal(emptyEnv['SOCKET_API_TOKEN'], 'both_tok')
    assert.equal(emptyEnv['SOCKET_API_KEY'], 'both_tok')

    hooks.deregister()
  })
})
