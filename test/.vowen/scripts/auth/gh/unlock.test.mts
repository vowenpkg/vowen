import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.ghUnlockMocks')

interface MockSpawnResult {
  error?: unknown
  status: number | null
  stderr?: string | undefined
}

interface UnlockMockState {
  currentPrincipal: () => { id: string; username: string }
  spawnSync: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockSpawnResult
  verifyGhCliCredential: (expectedLogin: string | undefined) => Promise<boolean>
  withCredentialKeychainRead: <T>(
    key: string,
    operation: () => Promise<T>,
  ) => Promise<T>
  runCredentialKeychainAccess: <T>(config: {
    bindingId: string
    mode: 'background' | 'attended-retry'
    operation: () => Promise<
      | { outcome: 'ready'; value: T }
      | { outcome: 'missing' }
      | {
          outcome: 'attention-required'
          reason: 'cancelled' | 'timed-out' | 'uncertain-failure'
        }
    >
  }) => Promise<
    | { outcome: 'ready'; value: T }
    | { outcome: 'missing' }
    | {
        outcome: 'attention-required'
        bindingId: string
        reason: 'cancelled' | 'timed-out' | 'uncertain-failure'
        recordedAt: number
      }
  >
}

const defaultPrincipal = () => ({ id: 'uid:501', username: 'tester' })
const defaultSpawnSync = (): MockSpawnResult => ({ status: 0, stderr: '' })
const defaultVerify = async () => true
const defaultWithRead = async <T,>(
  _key: string,
  operation: () => Promise<T>,
): Promise<T> => await operation()
const defaultRunAccess = async <T,>(config: {
  bindingId: string
  operation: () => Promise<
    | { outcome: 'ready'; value: T }
    | { outcome: 'missing' }
    | {
        outcome: 'attention-required'
        reason: 'cancelled' | 'timed-out' | 'uncertain-failure'
      }
  >
}) => {
  const result = await config.operation()
  if (result.outcome === 'attention-required') {
    return {
      outcome: 'attention-required' as const,
      bindingId: config.bindingId,
      reason: result.reason,
      recordedAt: 1000,
    }
  }
  return result
}

const mockState: UnlockMockState = {
  currentPrincipal: defaultPrincipal,
  spawnSync: defaultSpawnSync,
  verifyGhCliCredential: defaultVerify,
  withCredentialKeychainRead: defaultWithRead,
  runCredentialKeychainAccess: defaultRunAccess,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:unlock-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghUnlockMocks')]
          export function spawnSync(command, args, options) {
            return state.spawnSync(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:unlock-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghUnlockMocks')]
          export function currentLocalPrincipal() {
            return state.currentPrincipal()
          }
        `,
      }
    }
    if (url === 'mock:unlock-keychain-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghUnlockMocks')]
          export function runCredentialKeychainAccess(config) {
            return state.runCredentialKeychainAccess(config)
          }
        `,
      }
    }
    if (url === 'mock:unlock-keychain-prompt') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghUnlockMocks')]
          export function withCredentialKeychainRead(key, operation) {
            return state.withCredentialKeychainRead(key, operation)
          }
        `,
      }
    }
    if (url === 'mock:unlock-gh-storage') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghUnlockMocks')]
          export function verifyGhCliCredential(expectedLogin) {
            return state.verifyGhCliCredential(expectedLogin)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/unlock.mts')) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:unlock-child-process' }
      }
      if (specifier === '../identity.mts') {
        return { shortCircuit: true, url: 'mock:unlock-identity' }
      }
      if (specifier === '../keychain-access.mts') {
        return { shortCircuit: true, url: 'mock:unlock-keychain-access' }
      }
      if (specifier === '../keychain-prompt.mts') {
        return { shortCircuit: true, url: 'mock:unlock-keychain-prompt' }
      }
      if (specifier === './storage.mts') {
        return { shortCircuit: true, url: 'mock:unlock-gh-storage' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { GhKeychainRecoveryError, recoverGhKeychain } =
  await import('../../../../../.vowen/scripts/auth/gh/unlock.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.currentPrincipal = defaultPrincipal
  mockState.spawnSync = defaultSpawnSync
  mockState.verifyGhCliCredential = defaultVerify
  mockState.withCredentialKeychainRead = defaultWithRead
  mockState.runCredentialKeychainAccess = defaultRunAccess
}

function withPlatform<T>(platform: NodeJS.Platform, run: () => Promise<T>) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  return run().finally(() => {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  })
}

test('GhKeychainRecoveryError stores optional details', () => {
  const plain = new GhKeychainRecoveryError('native-storage', 'missing')
  assert.equal(plain.stage, 'native-storage')
  assert.equal(plain.reason, 'missing')
  assert.equal(plain.processStatus, undefined)
  assert.equal(plain.spawnErrorCode, undefined)
  assert.equal(plain.diagnostic, undefined)

  const detailed = new GhKeychainRecoveryError('unlock', 'unlock-failed', {
    processStatus: 51,
    spawnErrorCode: 'ENOENT',
    diagnostic: 'authentication-failed',
  })
  assert.equal(detailed.processStatus, 51)
  assert.equal(detailed.spawnErrorCode, 'ENOENT')
  assert.equal(detailed.diagnostic, 'authentication-failed')
})

test('rejects non-darwin platforms and principal lookup failures', async () => {
  resetMocks()

  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'linux' }), {
    ok: false,
    stage: 'platform',
    reason: 'unsupported-platform',
  })

  await withPlatform('linux', async () => {
    assert.deepEqual(await recoverGhKeychain(undefined), {
      ok: false,
      stage: 'platform',
      reason: 'unsupported-platform',
    })
  })

  mockState.currentPrincipal = () => {
    throw new Error('no user')
  }
  assert.deepEqual(await recoverGhKeychain('OctoCat', { platform: 'darwin' }), {
    ok: false,
    stage: 'coordinator',
    reason: 'keychain-coordinator-needs-attention',
  })
})

test('returns ok immediately when initial credential check succeeds', async () => {
  resetMocks()
  let spawned = false
  mockState.spawnSync = () => {
    spawned = true
    return { status: 0 }
  }

  assert.deepEqual(await recoverGhKeychain('OctoCat', { platform: 'darwin' }), {
    ok: true,
  })
  assert.equal(spawned, false)

  assert.deepEqual(await recoverGhKeychain(undefined, { platform: 'darwin' }), {
    ok: true,
  })
})

test('handles errors thrown by initial verifyGhCliCredential', async () => {
  resetMocks()
  mockState.verifyGhCliCredential = async () => {
    throw new GhKeychainRecoveryError('native-storage', 'initial-error')
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'native-storage',
    reason: 'initial-error',
  })

  resetMocks()
  let calls = 0
  mockState.verifyGhCliCredential = async () => {
    calls += 1
    if (calls === 1) {
      throw new Error('transient error')
    }
    return true
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: true,
  })
  assert.equal(calls, 2)
})

test('handles synchronous throws from spawnSync across error shapes', async () => {
  const cases: Array<{
    thrown: unknown
    expectedCode?: string
    expectedDiagnostic: 'output-overflow' | 'spawn-failed'
  }> = [
    {
      thrown: Object.assign(new Error('overflow'), { code: 'ENOBUFS' }),
      expectedCode: 'ENOBUFS',
      expectedDiagnostic: 'output-overflow',
    },
    {
      thrown: Object.assign(new Error('missing'), { code: 'ENOENT' }),
      expectedCode: 'ENOENT',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      thrown: Object.assign(new Error('access'), { code: 'EACCES' }),
      expectedCode: 'EACCES',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      thrown: Object.assign(new Error('perm'), { code: 'EPERM' }),
      expectedCode: 'EPERM',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      thrown: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
      expectedCode: 'ETIMEDOUT',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      thrown: Object.assign(new Error('io'), { code: 'EIO' }),
      expectedCode: 'other',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      thrown: 'non-object-error',
      expectedDiagnostic: 'spawn-failed',
    },
  ]

  for (const entry of cases) {
    resetMocks()
    mockState.verifyGhCliCredential = async () => false
    mockState.spawnSync = () => {
      throw entry.thrown
    }
    const outcome = await recoverGhKeychain('octocat', { platform: 'darwin' })
    assert.deepEqual(outcome, {
      ok: false,
      stage: 'unlock',
      reason: 'unlock-failed',
      ...(entry.expectedCode ? { spawnErrorCode: entry.expectedCode } : {}),
      diagnostic: entry.expectedDiagnostic,
    })
  }
})

test('handles spawnSync result.error and non-zero exit diagnostics', async () => {
  const resultCases: Array<{
    result: MockSpawnResult
    expectedReason: string
    expectedCode?: string
    expectedDiagnostic: string
  }> = [
    {
      result: {
        error: Object.assign(new Error('buf'), { code: 'ENOBUFS' }),
        status: null,
      },
      expectedReason: 'unlock-failed',
      expectedCode: 'ENOBUFS',
      expectedDiagnostic: 'output-overflow',
    },
    {
      result: {
        error: Object.assign(new Error('missing'), { code: 'ENOENT' }),
        status: 1,
      },
      expectedReason: 'unlock-failed',
      expectedCode: 'ENOENT',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      result: {
        error: new Error('plain error'),
        status: null,
      },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'spawn-failed',
    },
    {
      result: { status: null, stderr: '' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'process-terminated',
    },
    {
      result: { status: 128, stderr: '' },
      expectedReason: 'cancelled',
      expectedDiagnostic: 'unknown',
    },
    {
      result: { status: 51, stderr: 'Authentication failed' },
      expectedReason: 'authentication-failed',
      expectedDiagnostic: 'authentication-failed',
    },
    {
      result: { status: 1, stderr: 'User name or passphrase was incorrect' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'authentication-failed',
    },
    {
      result: { status: 1, stderr: 'Password is incorrect' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'authentication-failed',
    },
    {
      result: { status: 1, stderr: 'User interaction is not allowed.' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'authorization-denied',
    },
    {
      result: { status: 1, stderr: 'Interaction is not allowed' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'authorization-denied',
    },
    {
      result: { status: 1, stderr: 'User canceled the prompt' },
      expectedReason: 'cancelled',
      expectedDiagnostic: 'interaction-required',
    },
    {
      result: { status: 1, stderr: 'User cancelled' },
      expectedReason: 'cancelled',
      expectedDiagnostic: 'interaction-required',
    },
    {
      result: { status: 1, stderr: 'Operation was canceled' },
      expectedReason: 'cancelled',
      expectedDiagnostic: 'interaction-required',
    },
    {
      result: { status: 1, stderr: 'Operation was cancelled' },
      expectedReason: 'cancelled',
      expectedDiagnostic: 'interaction-required',
    },
    {
      result: {
        status: 1,
        stderr: 'The specified item could not be found in the keychain.',
      },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'keychain-not-found',
    },
    {
      result: { status: 1, stderr: 'Keychain could not be found' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'keychain-not-found',
    },
    {
      result: { status: 1, stderr: 'No such keychain' },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'keychain-not-found',
    },
    {
      result: { status: 1, stderr: undefined },
      expectedReason: 'unlock-failed',
      expectedDiagnostic: 'unknown',
    },
  ]

  for (const entry of resultCases) {
    resetMocks()
    mockState.verifyGhCliCredential = async () => false
    mockState.spawnSync = () => entry.result
    const outcome = await recoverGhKeychain('octocat', { platform: 'darwin' })
    assert.deepEqual(outcome, {
      ok: false,
      stage: 'unlock',
      reason: entry.expectedReason,
      processStatus: entry.result.status,
      ...(entry.expectedCode ? { spawnErrorCode: entry.expectedCode } : {}),
      diagnostic: entry.expectedDiagnostic,
    })
  }
})

test('handles post-unlock verification outcomes', async () => {
  // Post-unlock verify succeeds
  resetMocks()
  let calls = 0
  mockState.verifyGhCliCredential = async () => {
    calls += 1
    return calls === 2
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: true,
  })

  // Post-unlock verify returns false
  resetMocks()
  mockState.verifyGhCliCredential = async () => false
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'native-storage',
    reason: 'native-auth-not-verified',
  })

  // Post-unlock verify throws GhKeychainRecoveryError
  resetMocks()
  let errCalls = 0
  mockState.verifyGhCliCredential = async () => {
    errCalls += 1
    if (errCalls === 1) {
      return false
    }
    throw new GhKeychainRecoveryError('vowen-storage', 'token-mismatch')
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'vowen-storage',
    reason: 'token-mismatch',
  })

  // Post-unlock verify throws generic Error
  resetMocks()
  let genericCalls = 0
  mockState.verifyGhCliCredential = async () => {
    genericCalls += 1
    if (genericCalls === 1) {
      return false
    }
    throw new Error('network error')
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'native-storage',
    reason: 'native-auth-not-verified',
  })
})

test('handles coordinator short-circuit and non-GhKeychainRecoveryError throws', async () => {
  // Coordinator returns attention-required without running operation
  resetMocks()
  mockState.runCredentialKeychainAccess = async config => ({
    outcome: 'attention-required',
    bindingId: config.bindingId,
    reason: 'timed-out',
    recordedAt: 1000,
  })
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'coordinator',
    reason: 'keychain-coordinator-needs-attention',
  })

  // Coordinator throws generic error before failure is populated
  resetMocks()
  mockState.withCredentialKeychainRead = async () => {
    throw new Error('coordinator down')
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'coordinator',
    reason: 'keychain-coordinator-needs-attention',
  })

  // Coordinator throws generic error after operation already recorded a failure
  resetMocks()
  mockState.verifyGhCliCredential = async () => false
  mockState.runCredentialKeychainAccess = async config => {
    await config.operation()
    throw new Error('write failed')
  }
  assert.deepEqual(await recoverGhKeychain('octocat', { platform: 'darwin' }), {
    ok: false,
    stage: 'native-storage',
    reason: 'native-auth-not-verified',
  })
})
