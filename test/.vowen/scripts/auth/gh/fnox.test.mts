import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnSyncResponse {
  status: number | null
  error?: Error | undefined
  stdout?: string | undefined
}

interface FnoxMockState {
  managedPath: string
  safeEnv: Record<string, string | undefined> | undefined
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnSyncResponse
  spawnCalls: SpawnCall[]
  spawnCode: number | null
}

const MOCK_KEY = Symbol.for('vowen.test.ghFnoxMocks')
const mockState: FnoxMockState = {
  managedPath: '',
  safeEnv: {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stdout: '' }),
  spawnCalls: [],
  spawnCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fnox-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghFnoxMocks')]
          export function safeProcessEnv() {
            return state.safeEnv
          }
        `,
      }
    }
    if (url === 'mock:fnox-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghFnoxMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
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
        `,
      }
    }
    if (url === 'mock:fnox-managed-scanners') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghFnoxMocks')]
          export function managedFnoxPath() {
            return state.managedPath
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/auth/gh/fnox.mts')) {
      if (specifier === '../../process/safe-env.mts') {
        return { shortCircuit: true, url: 'mock:fnox-safe-env' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:fnox-child-process' }
      }
      if (specifier === '../../setup/security/lib/managed-scanners.mts') {
        return { shortCircuit: true, url: 'mock:fnox-managed-scanners' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildFnoxGhInvocation,
  fnoxCredentialImportReadiness,
  importGhTokenIntoFnox,
  removeGhTokenFromFnox,
  resolveFnoxExecutable,
  runWithFnoxGhCredential,
} = await import('../../../../../.vowen/scripts/auth/gh/fnox.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState(managedPath: string): void {
  mockState.managedPath = managedPath
  mockState.safeEnv = {}
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '' })
  mockState.spawnCalls.length = 0
  mockState.spawnCode = 0
}

function createExistingFnoxFile(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-fnox-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fnoxPath = path.join(dir, 'fnox')
  writeFileSync(fnoxPath, '')
  return fnoxPath
}

test('resolveFnoxExecutable and fnoxCredentialImportReadiness reflect binary presence', t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)

  assert.equal(resolveFnoxExecutable(), fnoxPath)
  assert.deepEqual(fnoxCredentialImportReadiness(), { ready: true })

  mockState.managedPath = path.join(path.dirname(fnoxPath), 'missing-fnox')
  assert.throws(
    () => resolveFnoxExecutable(),
    /fnox is unavailable\. Install it with/,
  )
  assert.deepEqual(fnoxCredentialImportReadiness(), {
    ready: false,
    reason: 'fnox-unavailable',
  })
})

test('importGhTokenIntoFnox strips token env vars, writes via stdin, and verifies readback', t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)
  const token = 'ghp_test_token_1234567890'
  mockState.safeEnv = {
    PATH: '/usr/bin',
    GH_TOKEN: 'leaked-gh',
    GITHUB_TOKEN: 'leaked-github',
    GH_ENTERPRISE_TOKEN: 'leaked-ghe',
    GITHUB_ENTERPRISE_TOKEN: 'leaked-github-e',
  }
  mockState.spawnSyncHandler = (_cmd, args) => {
    if (args[0] === 'get') {
      return { status: 0, stdout: `  ${token}\n` }
    }
    return { status: 0, stdout: '' }
  }

  const result = importGhTokenIntoFnox(token)
  assert.deepEqual(result, { ok: true })
  assert.equal(mockState.spawnSyncCalls.length, 3)

  const [providerCall, setCall, getCall] = mockState.spawnSyncCalls
  assert.equal(providerCall?.command, fnoxPath)
  assert.deepEqual(providerCall?.args, [
    'provider',
    'add',
    'vowen',
    'keychain',
    '--global',
  ])
  assert.deepEqual(providerCall?.options['env'], { PATH: '/usr/bin' })

  assert.deepEqual(setCall?.args, [
    'set',
    'GH_TOKEN',
    '--global',
    '--provider',
    'vowen',
    '--key-name',
    'github-token',
  ])
  assert.equal(setCall?.options['input'], token)

  assert.deepEqual(getCall?.args, ['get', 'GH_TOKEN'])
})

test('importGhTokenIntoFnox handles undefined safeProcessEnv and custom environment', t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)
  const token = 'ghp_custom_env_token_12345'
  mockState.safeEnv = undefined
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'get' ? { status: 0, stdout: token } : { status: 0, stdout: '' }

  assert.deepEqual(importGhTokenIntoFnox(token), { ok: true })
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options['env'], {})

  mockState.spawnSyncCalls.length = 0
  const explicitResult = importGhTokenIntoFnox(token, {
    environment: {
      KEEP: 'yes',
      GH_TOKEN: 'drop-1',
      GITHUB_TOKEN: 'drop-2',
      GH_ENTERPRISE_TOKEN: 'drop-3',
      GITHUB_ENTERPRISE_TOKEN: 'drop-4',
    },
  })
  assert.deepEqual(explicitResult, { ok: true })
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options['env'], { KEEP: 'yes' })
})

test('importGhTokenIntoFnox returns ok:false on set or readback failure', t => {
  const fnoxPath = createExistingFnoxFile(t)
  const token = 'ghp_failure_token_123456'

  // Non-zero set status short-circuits before readback.
  resetMockState(fnoxPath)
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'set' ? { status: 1, stdout: '' } : { status: 0, stdout: '' }
  assert.deepEqual(importGhTokenIntoFnox(token), { ok: false })
  assert.equal(mockState.spawnSyncCalls.length, 2)

  // Spawn error on set short-circuits before readback.
  resetMockState(fnoxPath)
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'set'
      ? { status: 0, error: new Error('ENOENT'), stdout: '' }
      : { status: 0, stdout: '' }
  assert.deepEqual(importGhTokenIntoFnox(token), { ok: false })
  assert.equal(mockState.spawnSyncCalls.length, 2)

  // Readback status non-zero.
  resetMockState(fnoxPath)
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'get' ? { status: 1, stdout: token } : { status: 0, stdout: '' }
  assert.deepEqual(importGhTokenIntoFnox(token), { ok: false })

  // Readback error defined.
  resetMockState(fnoxPath)
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'get'
      ? { status: 0, error: new Error('EIO'), stdout: token }
      : { status: 0, stdout: '' }
  assert.deepEqual(importGhTokenIntoFnox(token), { ok: false })

  // Readback token mismatch.
  resetMockState(fnoxPath)
  mockState.spawnSyncHandler = (_cmd, args) =>
    args[0] === 'get'
      ? { status: 0, stdout: 'different-token' }
      : { status: 0, stdout: '' }
  assert.deepEqual(importGhTokenIntoFnox(token), { ok: false })
})

test('buildFnoxGhInvocation validates gh command and strips token env vars', t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)

  assert.throws(
    () => buildFnoxGhInvocation([]),
    /fnox GitHub runner expects the gh command\./,
  )
  assert.throws(
    () => buildFnoxGhInvocation(['git', 'status']),
    /fnox GitHub runner expects the gh command\./,
  )

  mockState.safeEnv = undefined
  const emptyEnvInvocation = buildFnoxGhInvocation(['gh', 'auth', 'status'])
  assert.deepEqual(emptyEnvInvocation, {
    args: ['exec', '--', 'gh', 'auth', 'status'],
    env: {},
    executable: fnoxPath,
  })

  const customInvocation = buildFnoxGhInvocation(['gh', 'repo', 'view'], {
    environment: {
      HOME: '/tmp/home',
      GH_TOKEN: 'a',
      GITHUB_TOKEN: 'b',
      GH_ENTERPRISE_TOKEN: 'c',
      GITHUB_ENTERPRISE_TOKEN: 'd',
    },
  })
  assert.deepEqual(customInvocation, {
    args: ['exec', '--', 'gh', 'repo', 'view'],
    env: { HOME: '/tmp/home' },
    executable: fnoxPath,
  })
})

test('runWithFnoxGhCredential executes built invocation and normalizes exit code', async t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)
  mockState.safeEnv = { PATH: '/usr/local/bin', GH_TOKEN: 'should-strip' }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'gho_static_token_1234567890\n',
  })
  mockState.spawnCode = 0

  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'pr', 'list']), {
    code: 0,
  })
  assert.equal(mockState.spawnCalls[0]?.command, fnoxPath)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'exec',
    '--',
    'gh',
    'pr',
    'list',
  ])
  assert.deepEqual(mockState.spawnCalls[0]?.options, {
    env: { PATH: '/usr/local/bin' },
    shell: false,
    stdio: 'inherit',
    throws: false,
  })

  mockState.spawnCode = 4
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'issue', 'list']), {
    code: 4,
  })

  mockState.spawnCode = null
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'api', 'user']), {
    code: 1,
  })
})

test('fnox refuses ghu_* imports, supports stale-token removal, and runs native gh when Fnox has no static token or holds ghu_*', async t => {
  const fnoxPath = createExistingFnoxFile(t)
  resetMockState(fnoxPath)

  // Expiring ghu_* token is refused before touching fnox.
  assert.deepEqual(importGhTokenIntoFnox('ghu_1234567890abcdefghij'), {
    ok: false,
  })
  assert.equal(mockState.spawnSyncCalls.length, 0)

  // removeGhTokenFromFnox runs `fnox remove GH_TOKEN --global` with token env vars stripped.
  mockState.safeEnv = { PATH: '/usr/bin', GH_TOKEN: 'drop' }
  assert.deepEqual(removeGhTokenFromFnox(), { ok: true })
  assert.deepEqual(mockState.spawnSyncCalls[0]?.args, [
    'remove',
    'GH_TOKEN',
    '--global',
  ])
  assert.deepEqual(mockState.spawnSyncCalls[0]?.options['env'], {
    PATH: '/usr/bin',
  })

  // Missing fnox returns { ok: false } instead of throwing.
  mockState.managedPath = path.join(path.dirname(fnoxPath), 'missing-fnox')
  assert.deepEqual(removeGhTokenFromFnox(), { ok: false })

  // When Fnox has no stored GH_TOKEN (status !== 0), runWithFnoxGhCredential runs `gh` directly with stripped env.
  resetMockState(fnoxPath)
  mockState.safeEnv = {
    PATH: '/usr/local/bin',
    GH_TOKEN: 'stale',
    GITHUB_TOKEN: 'stale-2',
  }
  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'pr', 'list']), {
    code: 0,
  })
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['pr', 'list'])
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/usr/local/bin',
  })

  // When Fnox exits 0 with empty/whitespace stdout, runWithFnoxGhCredential falls back to native `gh`.
  resetMockState(fnoxPath)
  mockState.safeEnv = {
    PATH: '/usr/local/bin',
    GH_TOKEN: 'stale',
    GITHUB_TOKEN: 'stale-2',
  }
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '   \n' })
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'pr', 'status']), {
    code: 0,
  })
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['pr', 'status'])
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/usr/local/bin',
  })

  // When Fnox holds a stale ghu_* snapshot, runWithFnoxGhCredential still delegates to native `gh`.
  resetMockState(fnoxPath)
  mockState.safeEnv = { PATH: '/usr/local/bin', GH_TOKEN: 'stale' }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'ghu_1234567890abcdefghij\n',
  })
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'api', 'user']), {
    code: 0,
  })
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['api', 'user'])

  // When fnox is not installed, runWithFnoxGhCredential falls back to native `gh` with stripped token env vars.
  resetMockState(path.join(path.dirname(fnoxPath), 'missing-fnox'))
  mockState.safeEnv = {
    PATH: '/usr/local/bin',
    GH_TOKEN: 'stale',
    GITHUB_TOKEN: 'stale-2',
    GH_ENTERPRISE_TOKEN: 'stale-3',
    GITHUB_ENTERPRISE_TOKEN: 'stale-4',
  }
  mockState.spawnCode = 0
  assert.deepEqual(await runWithFnoxGhCredential(['gh', 'pr', 'view']), {
    code: 0,
  })
  assert.equal(mockState.spawnSyncCalls.length, 0)
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['pr', 'view'])
  assert.deepEqual(mockState.spawnCalls[0]?.options['env'], {
    PATH: '/usr/local/bin',
  })

  // Non-gh commands are still rejected even when fnox is unavailable.
  await assert.rejects(
    () => runWithFnoxGhCredential(['git', 'status']),
    /fnox GitHub runner expects the gh command\./,
  )
})
