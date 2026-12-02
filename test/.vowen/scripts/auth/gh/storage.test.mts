import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { GhStorageDiagnostic } from '../../../../../.vowen/scripts/auth/gh/storage.mts'

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnSyncResponse {
  status: number | null
  error?: Error | undefined
  stdout?: string | undefined
  stderr?: string | undefined
}

interface StorageMockState {
  safeEnv: Record<string, string | undefined> | undefined
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnSyncResponse
}

const MOCK_KEY = Symbol.for('vowen.test.ghStorageMocks')
const mockState: StorageMockState = {
  safeEnv: {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:storage-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghStorageMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    if (url === 'mock:storage-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghStorageMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/storage.mts')) {
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:storage-safe-env' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:storage-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ghTokenSourceKind, verifyGhCliCredential } =
  await import('../../../../../.vowen/scripts/auth/gh/storage.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState(): void {
  mockState.safeEnv = {
    PATH: '/usr/bin',
    GH_TOKEN: 'drop-1',
    GITHUB_TOKEN: 'drop-2',
    GH_ENTERPRISE_TOKEN: 'drop-3',
    GITHUB_ENTERPRISE_TOKEN: 'drop-4',
  }
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '', stderr: '' })
}

function makeStatusOutput(options: {
  account?: string
  source?: string
  scopes?: readonly string[]
}): string {
  const account = options.account ?? 'octocat'
  const source = options.source ?? 'keyring'
  const scopes = options.scopes ?? ['read:org', 'read:packages', 'workflow']
  const scopeText = scopes.map(s => `'${s}'`).join(', ')
  return [
    'github.com',
    `  ✓ Logged in to github.com account ${account} (${source})`,
    '  - Active account: true',
    `  - Token scopes: ${scopeText}`,
  ].join('\n')
}

test('ghTokenSourceKind classifies keyring, environment, hosts-file, and unknown', () => {
  assert.equal(ghTokenSourceKind(undefined), 'unknown')
  assert.equal(
    ghTokenSourceKind({
      authenticated: true,
      account: 'a',
      keyring: false,
      scopes: [],
      tokenSource: undefined,
    }),
    'unknown',
  )
  assert.equal(
    ghTokenSourceKind({
      authenticated: true,
      account: 'a',
      keyring: false,
      scopes: [],
      tokenSource: 'custom-store',
    }),
    'unknown',
  )
  for (const source of ['keyring', 'KEYRING']) {
    assert.equal(
      ghTokenSourceKind({
        authenticated: true,
        account: 'a',
        keyring: true,
        scopes: [],
        tokenSource: source,
      }),
      'keyring',
    )
  }
  for (const source of [
    'GH_TOKEN',
    'gh_token',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
    'GITHUB_TOKEN',
  ]) {
    assert.equal(
      ghTokenSourceKind({
        authenticated: true,
        account: 'a',
        keyring: false,
        scopes: [],
        tokenSource: source,
      }),
      'environment',
    )
  }
  for (const source of [
    '/Users/dev/.config/gh/hosts.yml',
    'C:\\Users\\dev\\AppData\\Roaming\\GitHub CLI\\hosts.yml',
    '~/.config/gh/hosts.yml',
  ]) {
    assert.equal(
      ghTokenSourceKind({
        authenticated: true,
        account: 'a',
        keyring: false,
        scopes: [],
        tokenSource: source,
      }),
      'hosts-file',
    )
  }
})

test('verifyGhCliCredential reports status-read-failed on gh auth status errors', async () => {
  resetMockState()
  const diagnostics: GhStorageDiagnostic[] = []
  const enoent = Object.assign(new Error('missing gh'), { code: 'ENOENT' })
  mockState.spawnSyncHandler = () => ({
    status: null,
    error: enoent,
  })

  const ok = await verifyGhCliCredential('octocat', {
    onDiagnostic: d => diagnostics.push(d),
  })
  assert.equal(ok, false)
  assert.deepEqual(diagnostics, [
    {
      stage: 'read',
      source: 'unknown',
      reason: 'status-read-failed',
      nativeStatus: null,
      spawnErrorCode: 'ENOENT',
    },
  ])
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options['env'], {
    PATH: '/usr/bin',
  })

  // Non-zero exit without error, and non-matching error code omitted.
  resetMockState()
  diagnostics.length = 0
  const invalidCodeError = Object.assign(new Error('weird'), {
    code: 'lowercase_bad',
  })
  mockState.spawnSyncHandler = () => ({
    status: 1,
    error: invalidCodeError,
    stdout: 'not logged in',
    stderr: '',
  })
  assert.equal(
    await verifyGhCliCredential(undefined, {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'read',
      source: 'unknown',
      reason: 'status-read-failed',
      nativeStatus: 1,
    },
  ])
})

test('verifyGhCliCredential reports account-or-scope-mismatch when login or scopes fail', async () => {
  const diagnostics: GhStorageDiagnostic[] = []

  // Unauthenticated parsed state (status 0 but empty output).
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '', stderr: '' })
  assert.equal(
    await verifyGhCliCredential('octocat', {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'read',
      source: 'unknown',
      reason: 'account-or-scope-mismatch',
      nativeStatus: 0,
    },
  ])

  // Missing required scope.
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: makeStatusOutput({ scopes: ['read:org'] }),
    stderr: '',
  })
  assert.equal(
    await verifyGhCliCredential('octocat', {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'read',
      source: 'keyring',
      reason: 'account-or-scope-mismatch',
      nativeStatus: 0,
    },
  ])

  // Account mismatch.
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: makeStatusOutput({ account: 'alice' }),
    stderr: '',
  })
  assert.equal(
    await verifyGhCliCredential('bob', {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'read',
      source: 'keyring',
      reason: 'account-or-scope-mismatch',
      nativeStatus: 0,
    },
  ])
})

test('verifyGhCliCredential handles api verification failures and success', async () => {
  const diagnostics: GhStorageDiagnostic[] = []

  // API probe fails with spawn error code.
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = (_cmd, args) => {
    if (args[0] === 'auth') {
      return { status: 0, stdout: makeStatusOutput({ account: 'Alice' }) }
    }
    return {
      status: 1,
      error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    }
  }
  assert.equal(
    await verifyGhCliCredential('alice', {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'verify',
      source: 'keyring',
      reason: 'verification-failed',
      nativeStatus: 1,
      spawnErrorCode: 'ETIMEDOUT',
    },
  ])

  // API probe fails without spawn error code.
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = (_cmd, args) => {
    if (args[0] === 'auth') {
      return {
        status: 0,
        stdout: makeStatusOutput({ source: '/Users/dev/.config/gh/hosts.yml' }),
      }
    }
    return { status: 22 }
  }
  assert.equal(
    await verifyGhCliCredential(undefined, {
      onDiagnostic: d => diagnostics.push(d),
    }),
    false,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'verify',
      source: 'hosts-file',
      reason: 'verification-failed',
      nativeStatus: 22,
    },
  ])

  // API probe succeeds with and without onDiagnostic callback.
  resetMockState()
  diagnostics.length = 0
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: makeStatusOutput({ account: 'octocat', source: 'keyring' }),
  })
  assert.equal(
    await verifyGhCliCredential('OCTOCAT', {
      onDiagnostic: d => diagnostics.push(d),
    }),
    true,
  )
  assert.deepEqual(diagnostics, [
    {
      stage: 'verify',
      source: 'keyring',
      reason: 'verified',
    },
  ])
  assert.equal(await verifyGhCliCredential(undefined), true)
})
