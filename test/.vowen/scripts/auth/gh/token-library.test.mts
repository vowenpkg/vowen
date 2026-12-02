import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'
import type { CredentialAddress } from '../../../../../.vowen/scripts/auth/types.mts'
import type { CredentialWriteOptions } from '../../../../../.vowen/scripts/auth/resolve.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface TokenLibraryMockState {
  CredentialKeychainReadError: typeof CredentialKeychainReadError
  safeEnv: Record<string, string | undefined> | undefined
  principal: { id: string; username: string }
  clearCacheCalls: number
  nativeGhCalls: number
  nativeGhResult: string | undefined
  nativeGhError: Error | undefined
  readKeychainResult: string | undefined
  readKeychainError: Error | undefined
  keychainAccessCalls: number
  keychainAccessOverride:
    | ((config: {
        bindingId: string
        mode: 'background' | 'attended-retry'
        operation: () => Promise<unknown>
      }) => Promise<unknown>)
    | undefined
  persistCalls: Array<{
    address: CredentialAddress
    value: string
    options: CredentialWriteOptions
  }>
  persistError: Error | undefined
  spawnCalls: SpawnCall[]
  spawnCode: number | null
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: () => { status: number | null; error?: Error | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.ghTokenLibraryMocks')
const mockState: TokenLibraryMockState = {
  CredentialKeychainReadError,
  safeEnv: {},
  principal: { id: 'uid:501', username: 'tester' },
  clearCacheCalls: 0,
  nativeGhCalls: 0,
  nativeGhResult: undefined,
  nativeGhError: undefined,
  readKeychainResult: undefined,
  readKeychainError: undefined,
  keychainAccessCalls: 0,
  keychainAccessOverride: undefined,
  persistCalls: [],
  persistError: undefined,
  spawnCalls: [],
  spawnCode: 0,
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tl-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    if (url === 'mock:tl-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return {
              code: state.spawnCode,
              signal: null,
              stdout: '',
              stderr: '',
              process: {},
            }
          }
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler()
          }
        `,
      }
    }
    if (url === 'mock:tl-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export function clearCache() {
            state.clearCacheCalls += 1
          }
          export const CredentialKeychainReadError = state.CredentialKeychainReadError
        `,
      }
    }
    if (url === 'mock:tl-gh-keyring') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export async function readNativeGhCredential() {
            state.nativeGhCalls += 1
            if (state.nativeGhError) {
              throw state.nativeGhError
            }
            return state.nativeGhResult
          }
        `,
      }
    }
    if (url === 'mock:tl-provider-creds') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export async function readKeychainCredential() {
            if (state.readKeychainError) {
              throw state.readKeychainError
            }
            return state.readKeychainResult
          }
        `,
      }
    }
    if (url === 'mock:tl-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export function currentLocalPrincipal() {
            return state.principal
          }
        `,
      }
    }
    if (url === 'mock:tl-keychain-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export async function runCredentialKeychainAccess(config) {
            state.keychainAccessCalls += 1
            if (state.keychainAccessOverride) {
              return await state.keychainAccessOverride(config)
            }
            return await config.operation(config.mode)
          }
        `,
      }
    }
    if (url === 'mock:tl-managed-value') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghTokenLibraryMocks')]
          export async function persistManagedCredentialValue(address, value, options) {
            state.persistCalls.push({ address, value, options })
            if (state.persistError) {
              throw state.persistError
            }
          }
        `,
      }
    }
    if (url === 'mock:tl-keychain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function writeGhKeychainCredential() {}
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/gh/token-library.mts',
      ) ||
      context.parentURL?.endsWith('/.vowen/scripts/auth/gh/org-reach.mts')
    ) {
      const map: Record<string, string> = {
        '../../process/safe-env.mts': 'mock:tl-safe-env',
        '../../process/child-process.mts': 'mock:tl-child-process',
        '../keychain/store.mts': 'mock:tl-keychain-store',
        '../../ai/provider/credentials.mts': 'mock:tl-provider-creds',
        '../capture/gh-keyring.mts': 'mock:tl-gh-keyring',
        '../identity.mts': 'mock:tl-identity',
        '../keychain-access.mts': 'mock:tl-keychain-access',
        '../managed-value.mts': 'mock:tl-managed-value',
        './keychain.mts': 'mock:tl-keychain',
      }
      if (map[specifier]) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  clearGhTokenResolutionCache,
  ghTokenIsUsable,
  isExpiringGhToken,
  orgReposReachable,
  resolveGhToken,
  runWithGhToken,
  runWithGhTokenAttendedRetry,
  runWithResolvedGhToken,
  storeGhToken,
} = await import('../../../../../.vowen/scripts/auth/gh/token-library.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const VALID_TOKEN = 'ghp_1234567890abcdefghij'
const SECOND_TOKEN = 'ghp_zyxwvutsrqponmlkjihg'
const EXPIRING_TOKEN = 'ghu_1234567890abcdefghij'
const EXPIRING_TOKEN_REFRESHED = 'ghu_zyxwvutsrqponmlkjihg'

function resetMockState(): void {
  mockState.safeEnv = {}
  mockState.principal = { id: 'uid:501', username: 'tester' }
  mockState.clearCacheCalls = 0
  mockState.nativeGhCalls = 0
  mockState.nativeGhResult = undefined
  mockState.nativeGhError = undefined
  mockState.readKeychainResult = undefined
  mockState.readKeychainError = undefined
  mockState.keychainAccessCalls = 0
  mockState.keychainAccessOverride = undefined
  mockState.persistCalls.length = 0
  mockState.persistError = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnCode = 0
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncHandler = () => ({ status: 0 })
  clearGhTokenResolutionCache()
}

test('ghTokenIsUsable and isExpiringGhToken classify token usability and ghu_* prefix', () => {
  assert.equal(ghTokenIsUsable(undefined), false)
  assert.equal(ghTokenIsUsable(12_345), false)
  assert.equal(ghTokenIsUsable('too-short'), false)
  assert.equal(ghTokenIsUsable('1234567890123456789'), false)
  assert.equal(ghTokenIsUsable('12345678901234567890'), true)

  assert.equal(isExpiringGhToken(undefined), false)
  assert.equal(isExpiringGhToken('ghu_short'), false)
  assert.equal(isExpiringGhToken(VALID_TOKEN), false)
  assert.equal(isExpiringGhToken('gho_1234567890abcdefghij'), false)
  assert.equal(isExpiringGhToken(EXPIRING_TOKEN), true)
})

test('resolveGhToken retrieves native gh auth token on demand without caching expiring ghu_* tokens', async () => {
  resetMockState()
  mockState.nativeGhResult = EXPIRING_TOKEN
  mockState.readKeychainResult = VALID_TOKEN

  const first = await resolveGhToken({ attendedRetry: true })
  assert.equal(first?.source, 'cli')
  assert.equal(first?.token, EXPIRING_TOKEN)
  assert.equal(mockState.nativeGhCalls, 1)

  // On-demand cli token is NOT cached for 8h: non-attended lookup misses.
  assert.equal(await resolveGhToken(), undefined)

  // Next attendedRetry calls gh auth token again and picks up the refreshed token.
  mockState.nativeGhResult = EXPIRING_TOKEN_REFRESHED
  const second = await resolveGhToken({ attendedRetry: true })
  assert.equal(second?.source, 'cli')
  assert.equal(second?.token, EXPIRING_TOKEN_REFRESHED)
  assert.equal(mockState.nativeGhCalls, 2)

  // Cancelled native Keychain read rethrows without falling back to static Keychain.
  resetMockState()
  mockState.nativeGhError = new CredentialKeychainReadError('cancelled', 128)
  mockState.readKeychainResult = VALID_TOKEN
  await assert.rejects(
    () => resolveGhToken({ attendedRetry: true }),
    error =>
      error instanceof CredentialKeychainReadError &&
      error.reason === 'cancelled',
  )

  // Non-cancelled native error falls back to keychain; expiring ghu_* keychain token is also never cached.
  resetMockState()
  mockState.nativeGhError = new CredentialKeychainReadError(
    'uncertain-failure',
    1,
  )
  mockState.readKeychainResult = EXPIRING_TOKEN
  const fallback = await resolveGhToken({ attendedRetry: true })
  assert.equal(fallback?.source, 'keychain')
  assert.equal(fallback?.token, EXPIRING_TOKEN)
  assert.equal(await resolveGhToken(), undefined)
})

test('resolveGhToken reads usable GH_TOKEN from env and ignores unusable env tokens', async () => {
  resetMockState()
  mockState.safeEnv = { GH_TOKEN: VALID_TOKEN }
  const resolved = await resolveGhToken()
  assert.equal(resolved?.source, 'env')
  assert.equal(resolved?.token, VALID_TOKEN)
  assert.equal(Object.getPrototypeOf(resolved), null)

  // Unusable env token falls through and returns undefined when attendedRetry is false.
  mockState.safeEnv = { GH_TOKEN: 'short' }
  assert.equal(await resolveGhToken(), undefined)

  // Undefined safeProcessEnv is handled gracefully.
  mockState.safeEnv = undefined
  assert.equal(await resolveGhToken(), undefined)
})

test('resolveGhToken caches keychain reads, dedupes in-flight retries, and respects expiry', async t => {
  resetMockState()
  mockState.readKeychainResult = VALID_TOKEN

  // Concurrent attendedRetry calls share the single pending read.
  let releaseRead!: () => void
  const gate = new Promise<void>(resolve => {
    releaseRead = resolve
  })
  mockState.keychainAccessOverride = async config => {
    await gate
    return await config.operation()
  }

  const p1 = resolveGhToken({ attendedRetry: true })
  const p2 = resolveGhToken({ attendedRetry: true })
  releaseRead()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(mockState.keychainAccessCalls, 1)
  assert.equal(mockState.clearCacheCalls, 1)
  assert.equal(r1?.source, 'keychain')
  assert.equal(r1?.token, VALID_TOKEN)
  assert.equal(r2?.token, VALID_TOKEN)

  // Subsequent non-attended read hits cache.
  const cached = await resolveGhToken()
  assert.equal(cached?.token, VALID_TOKEN)
  assert.equal(mockState.keychainAccessCalls, 1)

  // Subsequent attendedRetry does NOT reuse settled cache; re-reads keychain.
  mockState.keychainAccessOverride = undefined
  mockState.readKeychainResult = SECOND_TOKEN
  const retried = await resolveGhToken({ attendedRetry: true })
  assert.equal(mockState.keychainAccessCalls, 2)
  assert.equal(retried?.token, SECOND_TOKEN)

  // Expired cache entry misses and returns undefined when attendedRetry is false.
  const realNow = Date.now
  t.after(() => {
    Date.now = realNow
  })
  Date.now = () => realNow() + 9 * 60 * 60 * 1000
  assert.equal(await resolveGhToken(), undefined)
})

test('resolveGhToken handles unusable tokens, non-keychain errors, CredentialKeychainReadError, and mid-flight cache clear', async () => {
  // Unusable keychain value clears cache entry and returns undefined.
  resetMockState()
  mockState.readKeychainResult = 'short'
  assert.equal(await resolveGhToken({ attendedRetry: true }), undefined)
  assert.equal(await resolveGhToken(), undefined)

  // Non-CredentialKeychainReadError is converted to attention-required -> undefined.
  resetMockState()
  mockState.readKeychainError = new Error('unexpected')
  assert.equal(await resolveGhToken({ attendedRetry: true }), undefined)

  // CredentialKeychainReadError inside operation() is rethrown and clears pending entry.
  resetMockState()
  mockState.readKeychainError = new CredentialKeychainReadError(
    'cancelled',
    128,
  )
  await assert.rejects(
    () => resolveGhToken({ attendedRetry: true }),
    error =>
      error instanceof CredentialKeychainReadError &&
      error.reason === 'cancelled' &&
      error.status === 128,
  )
  assert.equal(await resolveGhToken(), undefined)

  // Mid-flight clearGhTokenResolutionCache() on both resolve and reject.
  resetMockState()
  mockState.readKeychainResult = VALID_TOKEN
  mockState.keychainAccessOverride = async config => {
    const result = await config.operation()
    clearGhTokenResolutionCache()
    return result
  }
  assert.equal(await resolveGhToken({ attendedRetry: true }), undefined)

  resetMockState()
  mockState.keychainAccessOverride = async () => {
    clearGhTokenResolutionCache()
    throw new Error('aborted after cache clear')
  }
  await assert.rejects(
    () => resolveGhToken({ attendedRetry: true }),
    /aborted after cache clear/,
  )
})

test('storeGhToken clears cache before and after persisting credential', async () => {
  resetMockState()
  await storeGhToken(VALID_TOKEN)
  assert.equal(mockState.persistCalls.length, 1)
  assert.deepEqual(mockState.persistCalls[0]?.address, {
    service: 'vowen-security',
    account: 'GH_TOKEN',
  })
  assert.equal(mockState.persistCalls[0]?.value, VALID_TOKEN)

  // Cache is still cleared in finally even when persist throws.
  resetMockState()
  mockState.persistError = new Error('write failed')
  await assert.rejects(() => storeGhToken(VALID_TOKEN), /write failed/)

  // Expiring ghu_* tokens are refused so they are never frozen in static Keychain storage.
  resetMockState()
  await assert.rejects(
    () => storeGhToken(EXPIRING_TOKEN),
    /Expiring GitHub CLI token \(ghu_\*\) must not be cached/,
  )
  assert.equal(mockState.persistCalls.length, 0)
})

test('runWithGhToken, runWithResolvedGhToken, and runWithGhTokenAttendedRetry execute commands', async () => {
  resetMockState()
  await assert.rejects(
    () => runWithGhToken(['gh', 'status']),
    /GitHub token unavailable/,
  )

  // Resolved from env: preserves GITHUB_TOKEN and returns spawn code.
  resetMockState()
  mockState.safeEnv = { GH_TOKEN: VALID_TOKEN, GITHUB_TOKEN: 'keep-me' }
  mockState.spawnCode = 3
  assert.deepEqual(await runWithGhToken(['gh', 'pr', 'view']), { code: 3 })
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['pr', 'view'])
  assert.equal(
    mockState.spawnCalls[0]?.options['shell'],
    process.platform === 'win32',
  )
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    GH_TOKEN: VALID_TOKEN,
    GITHUB_TOKEN: 'keep-me',
  })

  // Resolved from cli: deletes GITHUB_TOKEN and maps null exit code to 0.
  resetMockState()
  mockState.safeEnv = { PATH: '/bin', GITHUB_TOKEN: 'drop-me' }
  mockState.spawnCode = null
  assert.deepEqual(
    await runWithResolvedGhToken(['gh', 'api', 'user'], {
      source: 'cli',
      token: SECOND_TOKEN,
    }),
    { code: 0 },
  )
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/bin',
    GH_TOKEN: SECOND_TOKEN,
  })

  // Resolved from cli with expiring ghu_* token targeting `gh`: strips GH_TOKEN & GITHUB_TOKEN
  // so `gh` uses its native keyring and auto-refreshes transparently.
  resetMockState()
  mockState.safeEnv = {
    PATH: '/bin',
    GH_TOKEN: 'stale',
    GITHUB_TOKEN: 'drop-me',
  }
  mockState.spawnCode = 0
  assert.deepEqual(
    await runWithResolvedGhToken(['gh', 'api', 'user'], {
      source: 'cli',
      token: EXPIRING_TOKEN,
    }),
    { code: 0 },
  )
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/bin',
  })

  // Non-gh commands still receive the freshly retrieved ghu_* token via GH_TOKEN.
  resetMockState()
  mockState.safeEnv = { PATH: '/bin', GITHUB_TOKEN: 'drop-me' }
  mockState.spawnCode = 0
  assert.deepEqual(
    await runWithResolvedGhToken(['node', 'script.mts'], {
      source: 'cli',
      token: EXPIRING_TOKEN,
    }),
    { code: 0 },
  )
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/bin',
    GH_TOKEN: EXPIRING_TOKEN,
  })

  // runWithGhTokenAttendedRetry uses attendedRetry: true.
  resetMockState()
  mockState.readKeychainResult = VALID_TOKEN
  mockState.spawnCode = 0
  assert.deepEqual(
    await runWithGhTokenAttendedRetry(['gh', 'auth', 'status']),
    {
      code: 0,
    },
  )
  assert.equal(mockState.keychainAccessCalls, 1)
})

test('orgReposReachable probes repository access and handles failures', () => {
  resetMockState()
  mockState.safeEnv = { PATH: '/usr/bin' }
  mockState.spawnSyncHandler = () => ({ status: 0 })
  assert.equal(orgReposReachable(VALID_TOKEN), true)
  assert.equal(mockState.spawnSyncCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options['env'], {
    PATH: '/usr/bin',
    GH_TOKEN: VALID_TOKEN,
  })

  mockState.spawnSyncHandler = () => ({ status: 1 })
  assert.equal(orgReposReachable(VALID_TOKEN), false)

  mockState.spawnSyncHandler = () => ({
    status: 0,
    error: new Error('spawn failed'),
  })
  assert.equal(orgReposReachable(VALID_TOKEN), false)

  mockState.spawnSyncHandler = () => {
    throw new Error('sync throw')
  }
  assert.equal(orgReposReachable(VALID_TOKEN), false)
})
