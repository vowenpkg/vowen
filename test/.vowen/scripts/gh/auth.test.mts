import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gh/auth.mts', import.meta.url),
)

interface GhAuthStateMock {
  authenticated: boolean
  account: string | undefined
  scopes: string[]
  tokenSource: string
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface VerifyDiagnostic {
  stage: 'import' | 'read' | 'verify'
  source: 'environment' | 'hosts-file' | 'keyring' | 'unknown'
  reason: string
  nativeStatus?: number | null | undefined
  spawnErrorCode?: string | undefined
}

interface RecoveryResult {
  ok: boolean
  stage?:
    | 'coordinator'
    | 'native-storage'
    | 'platform'
    | 'unlock'
    | 'vowen-storage'
  reason?: string
  processStatus?: number | null | undefined
  spawnErrorCode?: string | undefined
  diagnostic?: string | undefined
}

interface AuthMockState {
  scriptArgs: string[]
  logs: LogEntry[]
  stdioCalls: unknown[]
  tokenSourceKind: 'environment' | 'hosts-file' | 'keyring' | 'unknown'
  verifyResult: boolean
  verifyDiagnostic: VerifyDiagnostic | undefined
  verifyCalls: Array<string | undefined>
  captureResult: {
    stored: boolean
    stage?: string | undefined
    reason?: string | undefined
  }
  captureCalls: number
  fnoxReadiness: { ready: boolean }
  recoveryResult: RecoveryResult
  recoveryCalls: Array<string | undefined>
  reapedCount: number
  authStates: GhAuthStateMock[]
  readAuthCalls: number
  authProblemsOverride:
    | ((state: GhAuthStateMock, required: readonly string[]) => string[])
    | undefined
  spawnGhLoginCalls: Array<{
    expectedLogin?: string | undefined
    repository?: string | undefined
  }>
  scopeAddCalls: Array<readonly string[]>
  scopeDropCalls: Array<readonly string[]>
  scopeExitCode: number
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnError: Error | undefined
}

const REQUIRED_SCOPES = ['read:org', 'read:packages', 'workflow'] as const

const MOCK_KEY = Symbol.for('vowen.test.ghAuthEntryMocks')
const mockState: AuthMockState = {
  scriptArgs: [],
  logs: [],
  stdioCalls: [],
  tokenSourceKind: 'keyring',
  verifyResult: true,
  verifyDiagnostic: undefined,
  verifyCalls: [],
  captureResult: { stored: true },
  captureCalls: 0,
  fnoxReadiness: { ready: true },
  recoveryResult: { ok: true },
  recoveryCalls: [],
  reapedCount: 0,
  authStates: [],
  readAuthCalls: 0,
  authProblemsOverride: undefined,
  spawnGhLoginCalls: [],
  scopeAddCalls: [],
  scopeDropCalls: [],
  scopeExitCode: 0,
  spawnCalls: [],
  spawnError: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-auth-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function scriptStdio(stdio) {
            state.stdioCalls.push(stdio)
            return stdio
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-storage') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export function ghTokenSourceKind() {
            return state.tokenSourceKind
          }
          export async function verifyGhCliCredential(account, options = {}) {
            state.verifyCalls.push(account)
            if (state.verifyDiagnostic && options.onDiagnostic) {
              options.onDiagnostic(state.verifyDiagnostic)
            }
            return state.verifyResult
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-capture') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export async function captureFromGh() {
            state.captureCalls += 1
            return state.captureResult
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-fnox') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export function fnoxCredentialImportReadiness() {
            return state.fnoxReadiness
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-unlock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export async function recoverGhKeychain(expectedLogin) {
            state.recoveryCalls.push(expectedLogin)
            return state.recoveryResult
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-device-code') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isGithubLogin(value) {
            const parts = value.split('-')
            return (
              value.length > 0 &&
              value.length <= 39 &&
              parts.every(part => part.length > 0 && !/[^A-Za-z0-9]/.test(part))
            )
          }
          export function deviceFlowOrg(options = {}) {
            const { repository } = options
            if (repository !== undefined) {
              const [owner, name, ...extra] = repository.split('/')
              if (
                !owner ||
                !isGithubLogin(owner) ||
                !name ||
                /[^A-Za-z0-9_.-]/.test(name) ||
                extra.length > 0
              ) {
                throw new Error('GitHub target is invalid.')
              }
              return owner
            }
            return ''
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            if (state.spawnError) {
              throw state.spawnError
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export function missingScopes(authState, required) {
            const held = new Set(authState.scopes)
            return required.filter(scope => !held.has(scope))
          }
          export function ghAuthProblems(authState, required) {
            if (state.authProblemsOverride) {
              return state.authProblemsOverride(authState, required)
            }
            const problems = []
            if (!authState.authenticated) {
              problems.push('not logged in to github.com')
            }
            const missing = missingScopes(authState, required)
            if (missing.length > 0) {
              problems.push('missing scope(s): ' + missing.join(', '))
            }
            return problems
          }
          export function readGhAuthState() {
            const index = Math.min(state.readAuthCalls, Math.max(0, state.authStates.length - 1))
            state.readAuthCalls += 1
            return (
              state.authStates[index] ?? {
                authenticated: false,
                account: undefined,
                scopes: [],
                tokenSource: '',
              }
            )
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-device-flow') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export const GH_LOGIN_SCOPES = ['read:org', 'read:packages', 'workflow']
          export function renderGhLoginCommand() {
            return 'gh auth login --hostname github.com --git-protocol ssh --scopes read:org,read:packages,workflow --web'
          }
          export async function spawnGhLogin(options) {
            state.spawnGhLoginCalls.push(options)
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-hosts-file') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const GH_DEFAULT_HOST = 'github.com'`,
      }
    }
    if (url === 'mock:gh-auth-orphan-sweep') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export async function reapAbandonedAuthFlows() {
            return { reaped: state.reapedCount }
          }
        `,
      }
    }
    if (url === 'mock:gh-auth-scope-cli') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAuthEntryMocks')]
          export function parseScopeList(raw) {
            return raw.flatMap(entry => entry.split(/[,\\s]+/u)).filter(Boolean)
          }
          export async function runScopeAdd(scopes) {
            state.scopeAddCalls.push(scopes)
            return state.scopeExitCode
          }
          export async function runScopeDrop(scopes) {
            state.scopeDropCalls.push(scopes)
            return state.scopeExitCode
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/gh/auth.mts')) {
      const mapping: Record<string, string> = {
        '../process/script-output.mts': 'mock:gh-auth-script-output',
        '../auth/gh/storage.mts': 'mock:gh-auth-storage',
        '../auth/capture/gh-keyring.mts': 'mock:gh-auth-capture',
        '../auth/gh/fnox.mts': 'mock:gh-auth-fnox',
        '../auth/gh/unlock.mts': 'mock:gh-auth-unlock',
        '../registry/gh-device-code.mts': 'mock:gh-auth-device-code',
        '../process/child-process.mts': 'mock:gh-auth-child-process',
        '../registry/gh-auth.mts': 'mock:gh-auth-registry',
        '../registry/gh-device-flow.mts': 'mock:gh-auth-device-flow',
        '../registry/gh-hosts-file.mts': 'mock:gh-auth-hosts-file',
        '../agent-orphan-sweep.mts': 'mock:gh-auth-orphan-sweep',
        '../registry/gh-scope-cli.mts': 'mock:gh-auth-scope-cli',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { loginIsSatisfied, main, parseGhLoginArgs, renderHeldScopes } =
  await import('../../../../.vowen/scripts/gh/auth.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState() {
  mockState.scriptArgs = []
  mockState.logs = []
  mockState.stdioCalls = []
  mockState.tokenSourceKind = 'keyring'
  mockState.verifyResult = true
  mockState.verifyDiagnostic = undefined
  mockState.verifyCalls = []
  mockState.captureResult = { stored: true }
  mockState.captureCalls = 0
  mockState.fnoxReadiness = { ready: true }
  mockState.recoveryResult = { ok: true }
  mockState.recoveryCalls = []
  mockState.reapedCount = 0
  mockState.authStates = []
  mockState.readAuthCalls = 0
  mockState.authProblemsOverride = undefined
  mockState.spawnGhLoginCalls = []
  mockState.scopeAddCalls = []
  mockState.scopeDropCalls = []
  mockState.scopeExitCode = 0
  mockState.spawnCalls = []
  mockState.spawnError = undefined
  process.exitCode = undefined
}

function cleanState(account: string | undefined = 'octocat'): GhAuthStateMock {
  return {
    authenticated: true,
    account,
    scopes: [...REQUIRED_SCOPES],
    tokenSource: 'keyring',
  }
}

test('renderHeldScopes formats scope arrays and empty fallback', () => {
  assert.equal(renderHeldScopes([]), 'no scopes')
  assert.equal(renderHeldScopes(['read:org', 'workflow']), 'read:org, workflow')
})

test('loginIsSatisfied checks authentication and required scopes', () => {
  assert.equal(
    loginIsSatisfied({ authenticated: false, scopes: [...REQUIRED_SCOPES] }),
    false,
  )
  assert.equal(
    loginIsSatisfied({ authenticated: true, scopes: ['read:org'] }),
    false,
  )
  assert.equal(
    loginIsSatisfied({ authenticated: true, scopes: [...REQUIRED_SCOPES] }),
    true,
  )
})

test('parseGhLoginArgs parses login flags and validates repository and user', () => {
  assert.deepEqual(parseGhLoginArgs([]), {
    expectedLogin: undefined,
    repository: undefined,
  })
  assert.deepEqual(
    parseGhLoginArgs([
      'login',
      '--repo',
      'vowen/cli',
      '--user',
      'octocat',
      '--unlock-keychain',
    ]),
    {
      expectedLogin: 'octocat',
      repository: 'vowen/cli',
      unlockKeychain: true,
    },
  )
  assert.deepEqual(parseGhLoginArgs(['--user', 'alice']), {
    expectedLogin: 'alice',
    repository: undefined,
  })
  assert.throws(() => parseGhLoginArgs(['--repo', 'invalid']), /invalid/)
  assert.throws(
    () => parseGhLoginArgs(['--user', 'not valid!']),
    /GitHub identity is invalid/,
  )
  assert.throws(() => parseGhLoginArgs(['--unknown']))
})

test('main status handles clean logins with and without account name', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  resetMockState()
  mockState.authStates = [cleanState('octocat')]
  assert.equal(await main(['status']), 0)
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.verifyCalls, ['octocat'])
  assert.match(
    mockState.logs[0]?.message ?? '',
    /authenticated as octocat — native \(keyring\) token carrying read:org, read:packages, workflow\./,
  )
  assert.equal(mockState.logs[0]?.level, 'success')

  resetMockState()
  mockState.tokenSourceKind = 'environment'
  mockState.authProblemsOverride = () => []
  mockState.authStates = [
    {
      authenticated: true,
      account: undefined,
      scopes: [],
      tokenSource: 'GH_TOKEN',
    },
  ]
  assert.equal(await main(['status']), 0)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /authenticated — native \(environment\) token carrying no scopes\./,
  )
})

test('main status reports auth problems and credential verification failures', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  resetMockState()
  mockState.authStates = [
    {
      authenticated: false,
      account: undefined,
      scopes: [],
      tokenSource: '',
    },
  ]
  assert.equal(await main(['status']), 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.verifyCalls, [])
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]?.message ?? '', /not logged in/)

  resetMockState()
  mockState.authStates = [cleanState('octocat')]
  mockState.verifyResult = false
  assert.equal(await main(['status']), 1)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /GitHub credential verification could not run\./,
  )

  resetMockState()
  mockState.authStates = [cleanState('octocat')]
  mockState.verifyResult = false
  mockState.verifyDiagnostic = {
    stage: 'verify',
    source: 'keyring',
    reason: 'verification-failed',
  }
  assert.equal(await main(['status']), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /failed at verify \(verification-failed\)\./,
  )

  resetMockState()
  mockState.authStates = [cleanState('octocat')]
  mockState.verifyResult = false
  mockState.verifyDiagnostic = {
    stage: 'read',
    source: 'keyring',
    reason: 'status-read-failed',
    nativeStatus: null,
    spawnErrorCode: 'ENOENT',
  }
  assert.equal(await main(['status']), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /failed at read \(status-read-failed, exit unknown, ENOENT\)\./,
  )

  resetMockState()
  mockState.authStates = [cleanState('octocat')]
  mockState.verifyResult = false
  mockState.verifyDiagnostic = {
    stage: 'verify',
    source: 'keyring',
    reason: 'verification-failed',
    nativeStatus: 2,
  }
  assert.equal(await main(['status']), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /failed at verify \(verification-failed, exit 2\)\./,
  )
})

test('main login --unlock-keychain covers recovery success and failure stages', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  resetMockState()
  mockState.recoveryResult = { ok: true }
  assert.equal(
    await main(['login', '--unlock-keychain', '--user', 'octocat']),
    0,
  )
  assert.deepEqual(mockState.recoveryCalls, ['octocat'])
  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /native Keychain and vowen credential verified/,
  )

  resetMockState()
  mockState.recoveryResult = {
    ok: false,
    stage: 'platform',
    reason: 'macOS only',
  }
  assert.equal(await main(['--unlock-keychain']), 1)
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Keychain recovery stopped at platform: macOS only\. No browser login started\./,
  )

  resetMockState()
  mockState.recoveryResult = {
    ok: false,
    stage: 'unlock',
    reason: 'could not unlock',
  }
  assert.equal(await main(['--unlock-keychain']), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Keychain recovery stopped at unlock: could not unlock\. No browser login started\./,
  )

  resetMockState()
  mockState.recoveryResult = {
    ok: false,
    stage: 'unlock',
    reason: 'unlock failed',
    processStatus: null,
    spawnErrorCode: 'ENOENT',
    diagnostic: 'spawn-failed',
  }
  assert.equal(await main(['--unlock-keychain']), 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /\(process status unknown; spawn error ENOENT; diagnostic spawn-failed\)/,
  )

  resetMockState()
  mockState.recoveryResult = {
    ok: false,
    stage: 'unlock',
    reason: 'unlock failed',
    processStatus: 1,
  }
  assert.equal(await main(['--unlock-keychain']), 1)
  assert.match(mockState.logs[0]?.message ?? '', /\(process status 1\)/)
})

test('main login handles fnox unavailability, orphan reaping, and login reuse', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  // Expiring native ghu_* logins succeed even when fnox is unavailable.
  resetMockState()
  mockState.fnoxReadiness = { ready: false }
  mockState.authStates = [cleanState('octocat'), cleanState('octocat')]
  mockState.captureResult = { stored: true }
  assert.equal(await main([]), 0)
  assert.equal(mockState.captureCalls, 1)

  // Non-expiring tokens that require Fnox fail cleanly at storage when fnox is unavailable.
  resetMockState()
  mockState.fnoxReadiness = { ready: false }
  mockState.authStates = [cleanState('octocat')]
  mockState.captureResult = {
    stored: false,
    stage: 'storage',
    reason: 'fnox is unavailable',
  }
  assert.equal(await main([]), 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' && /fnox is unavailable/.test(entry.message),
    ),
  )

  resetMockState()
  mockState.reapedCount = 2
  mockState.authStates = [cleanState('OctoCat'), cleanState('OctoCat')]
  assert.equal(await main(['--user', 'octocat']), 0)
  assert.equal(mockState.spawnGhLoginCalls.length, 0)
  assert.equal(mockState.captureCalls, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'warn' &&
        /reaped 2 abandoned auth flow process\(es\)\./.test(entry.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' &&
        /reusing it without a browser flow/.test(entry.message),
    ),
  )
})

test('main login runs browser flow, validates settled state, and captures to fnox', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  // Account mismatch before and after browser flow (with undefined & defined accounts).
  resetMockState()
  mockState.authStates = [
    {
      authenticated: false,
      account: undefined,
      scopes: [],
      tokenSource: '',
    },
    {
      authenticated: true,
      account: undefined,
      scopes: ['read:org'],
      tokenSource: 'keyring',
    },
  ]
  assert.equal(
    await main(['login', '--repo', 'vowen/cli', '--user', 'octocat']),
    1,
  )
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.spawnGhLoginCalls, [
    { expectedLogin: 'octocat', repository: 'vowen/cli' },
  ])
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' &&
        /authenticated account unknown does not match octocat/.test(
          entry.message,
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        /still not authenticated/.test(entry.message) &&
        /authenticated account unknown does not match octocat/.test(
          entry.message,
        ),
    ),
  )

  // Defined account mismatch before & after, plus captureFromGh failures and success.
  resetMockState()
  mockState.authStates = [cleanState('other-user'), cleanState('another-user')]
  assert.equal(await main(['login', '--user', 'octocat']), 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        /authenticated account another-user does not match octocat/.test(
          entry.message,
        ),
    ),
  )

  // Before list empty while !loginIsSatisfied, settled clean, captureFromGh fails with fallback details.
  resetMockState()
  mockState.authProblemsOverride = () => []
  mockState.authStates = [
    {
      authenticated: false,
      account: 'octocat',
      scopes: [],
      tokenSource: '',
    },
    cleanState('octocat'),
  ]
  mockState.captureResult = { stored: false }
  assert.equal(await main(['login']), 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        /storage: verification failed/.test(entry.message),
    ),
  )

  // Settled clean, captureFromGh fails with explicit stage and reason.
  resetMockState()
  mockState.authStates = [
    {
      authenticated: false,
      account: undefined,
      scopes: [],
      tokenSource: '',
    },
    cleanState('octocat'),
  ]
  mockState.captureResult = {
    stored: false,
    stage: 'verify',
    reason: 'mismatch',
  }
  assert.equal(await main(['login']), 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' && /\(verify: mismatch\)/.test(entry.message),
    ),
  )

  // Settled clean and captureFromGh succeeds -> delegates to reportStatus().
  resetMockState()
  mockState.authStates = [
    {
      authenticated: false,
      account: undefined,
      scopes: [],
      tokenSource: '',
    },
    cleanState('octocat'),
    cleanState('octocat'),
  ]
  mockState.captureResult = { stored: true }
  assert.equal(await main(['login']), 0)
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.at(-1)?.level, 'success')
})

test('main routes scope:add, scope:drop, passthrough gh auth subcommands, and default argv', async t => {
  t.after(() => {
    process.exitCode = undefined
  })

  resetMockState()
  mockState.scopeExitCode = 2
  assert.equal(await main(['scope:add', 'write:packages,gist']), 2)
  assert.deepEqual(mockState.scopeAddCalls, [['write:packages', 'gist']])

  resetMockState()
  mockState.scopeExitCode = 3
  assert.equal(await main(['scope:drop', 'workflow']), 3)
  assert.deepEqual(mockState.scopeDropCalls, [['workflow']])

  // Passthrough logout and refresh inject --hostname github.com when omitted.
  resetMockState()
  assert.equal(await main(['logout']), 0)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'gh',
    args: ['auth', 'logout', '--hostname', 'github.com'],
    options: { stdio: 'inherit' },
  })
  assert.deepEqual(mockState.stdioCalls, ['inherit'])

  resetMockState()
  assert.equal(await main(['refresh']), 0)
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'auth',
    'refresh',
    '--hostname',
    'github.com',
  ])

  // Explicit hostname flags (-h, --hostname, --hostname=...) are preserved without duplication.
  for (const args of [
    ['logout', '-h', 'ghe.example.com'],
    ['refresh', '--hostname', 'ghe.example.com'],
    ['logout', '--hostname=ghe.example.com'],
    ['token', '--user', 'octocat'],
  ]) {
    resetMockState()
    assert.equal(await main(args), 0)
    assert.deepEqual(mockState.spawnCalls[0]?.args, ['auth', ...args])
  }

  // Spawn failure sets exitCode = 1 and returns 1.
  resetMockState()
  mockState.spawnError = new Error('gh failed')
  assert.equal(await main(['token']), 1)
  assert.equal(process.exitCode, 1)

  // Default argv reads from getScriptArgs().
  resetMockState()
  mockState.scriptArgs = ['status']
  mockState.authStates = [cleanState('octocat')]
  assert.equal(await main(), 0)
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-auth-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const childMock = path.join(dir, 'child-process.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `import process from 'node:process'
export async function spawn(command, args = []) {
  process.stdout.write('SPAWN:' + [command, ...args].join(' ') + '\\n')
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/gh/auth.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /routes gh auth/)

  const runResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'token'],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0, runResult.stderr)
  assert.match(runResult.stdout, /SPAWN:gh auth token/)
})

test('CLI login integrates real gh-keyring and fnox checks when fnox is unavailable', t => {
  if (process.platform === 'win32') {
    return
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-auth-real-keyring-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binDir = path.join(dir, 'bin')
  const homeDir = path.join(dir, 'home')
  const fakeGh = path.join(binDir, 'gh')
  const promptMock = path.join(dir, 'keychain-prompt.mjs')
  const promptPreload = path.join(dir, 'prompt-preload.mjs')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  writeFileSync(
    promptMock,
    'export async function withCredentialKeychainRead(_key, op) { return await op() }\n',
  )
  writeFileSync(
    promptPreload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/auth/capture/gh-keyring.mts') && specifier === '../keychain-prompt.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(promptMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )
  writeFileSync(
    fakeGh,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'auth' && args[1] === 'status') {
  console.log('github.com')
  console.log('  ✓ Logged in to github.com account octocat (keyring)')
  console.log("  - Token scopes: 'read:org', 'read:packages', 'workflow'")
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'token') {
  console.log(process.env.FAKE_GH_TOKEN || '')
  process.exit(0)
}
if (args[0] === 'api') {
  process.exit(0)
}
process.exit(1)
`,
  )
  chmodSync(fakeGh, 0o755)

  const baseEnv = {
    ...process.env,
    HOME: homeDir,
    PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
    VOWEN_HOME: path.join(homeDir, '.vowen'),
  }

  // Expiring ghu_* token succeeds without fnox installed.
  const expiringRun = nodeSpawnSync(
    process.execPath,
    ['--import', promptPreload, SCRIPT_PATH, 'login'],
    {
      encoding: 'utf8',
      env: { ...baseEnv, FAKE_GH_TOKEN: 'ghu_1234567890abcdefghij' },
      timeout: 15_000,
    },
  )
  assert.equal(
    expiringRun.status,
    0,
    `expected exit 0, got stdout=${expiringRun.stdout} stderr=${expiringRun.stderr}`,
  )
  assert.match(
    `${expiringRun.stdout}\n${expiringRun.stderr}`,
    /authenticated as octocat/u,
  )

  // Non-expiring gho_* token fails cleanly at storage when fnox is unavailable.
  const staticRun = nodeSpawnSync(
    process.execPath,
    ['--import', promptPreload, SCRIPT_PATH, 'login'],
    {
      encoding: 'utf8',
      env: { ...baseEnv, FAKE_GH_TOKEN: 'gho_1234567890abcdefghij' },
      timeout: 15_000,
    },
  )
  assert.equal(staticRun.status, 1)
  assert.match(
    `${staticRun.stdout}\n${staticRun.stderr}`,
    /fnox is unavailable/u,
  )
})
