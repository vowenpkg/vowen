import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'error' | 'group' | 'groupEnd' | 'log' | 'warn'
  message?: string | undefined
}

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockChildProcess extends EventEmitter {
  stdout: EventEmitter | null
  stderr: EventEmitter | null
  kill: () => boolean
}

interface MockChildHandle {
  childProcess: MockChildProcess
  promise: Promise<unknown> & { process: MockChildProcess }
  resolvePromise: (value?: unknown) => void
  rejectPromise: (error: Error) => void
}

interface MockState {
  env: Record<string, string | undefined>
  isMainModule: boolean
  isWin32: boolean
  logs: LogEntry[]
  stdoutWrites: string[]
  stderrWrites: string[]
  scriptArgs: string[]
  scratchCwd: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  spawnCalls: SpawnCall[]
  spawnSyncCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockChildHandle
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout?: string | undefined }
  reapAbandonedAuthFlows: () => Promise<{ reaped: number }>
  readPnpmRegistryToken: () => string | undefined
  saveExplicitNpmBrowserSelection: (cfg: unknown) => Promise<void>
  savedBrowserSelections: unknown[]
  createNpmAuthBrowserFlow: (
    onCleanupFailure: () => void,
    options?: {
      onBrowserTaskFinished?:
        | ((account: string | undefined) => void)
        | undefined
    },
  ) => Record<string, unknown>
  finishNpmAuthBrowser: (
    flow: Record<string, unknown>,
    code: number,
  ) => Promise<void>
  openNpmAuthBrowser: (cfg: Record<string, unknown>) => Promise<void>
  openNpmAuthBrowserCalls: Array<Record<string, unknown>>
  verifyExplicitNpmBrowserSelection: (
    browserId: string,
    account: string,
  ) => Promise<void>
  verifiedBrowserSelections: Array<{ browserId: string; account: string }>
  resolveNpmLoginRequestIdentity: (
    input: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>
  withPendingNpmLoginExitCode: (
    identity: Record<string, unknown>,
    op: () => Promise<number>,
  ) => Promise<number>
  installNpmToken: (token: string, env: NodeJS.ProcessEnv) => boolean
  installedTokens: Array<{ token: string; env: NodeJS.ProcessEnv }>
  npmWhoamiWithToken: (
    token: string,
    env: NodeJS.ProcessEnv,
  ) => string | undefined
  persistNpmLoginToken: (tool: 'npm' | 'pnpm') => Promise<void>
  persistedLoginTools: Array<'npm' | 'pnpm'>
  resolveNpmAuth: (
    env: NodeJS.ProcessEnv,
    whoami: (
      tool: 'npm' | 'pnpm',
      env: NodeJS.ProcessEnv,
    ) => string | undefined,
    whoamiWithToken: (
      token: string,
      env: NodeJS.ProcessEnv,
    ) => string | undefined,
  ) => Promise<{
    account: string | undefined
    keychainReadError?: { status?: number | undefined } | undefined
    token: string | undefined
    source: string
  }>
  storeKeychainNpmToken: (token: string) => Promise<boolean>
  storedKeychainTokens: string[]
}

function makeMockChild(options?: { withStreams?: boolean }): MockChildHandle {
  const withStreams = options?.withStreams ?? true
  const childProcess = new EventEmitter() as MockChildProcess
  childProcess.stdout = withStreams ? new EventEmitter() : null
  childProcess.stderr = withStreams ? new EventEmitter() : null
  childProcess.kill = () => true
  let resolvePromise!: (value?: unknown) => void
  let rejectPromise!: (error: Error) => void
  const base = new Promise<unknown>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  const promise = Object.assign(base, {
    process: childProcess,
  }) as Promise<unknown> & { process: MockChildProcess }
  return { childProcess, promise, resolvePromise, rejectPromise }
}

const MOCK_KEY = Symbol.for('vowen.test.npmAuthRunMocks')

const mockState: MockState = {
  env: {},
  isMainModule: true,
  isWin32: false,
  logs: [],
  stdoutWrites: [],
  stderrWrites: [],
  scriptArgs: [],
  scratchCwd: os.tmpdir(),
  runMainCalls: [],
  spawnCalls: [],
  spawnSyncCalls: [],
  spawnHandler: () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.emit('exit', 0)
      handle.resolvePromise({ code: 0 })
    })
    return handle
  },
  spawnSyncHandler: () => ({ status: 0, stdout: '' }),
  reapAbandonedAuthFlows: async () => ({ reaped: 0 }),
  readPnpmRegistryToken: () => undefined,
  saveExplicitNpmBrowserSelection: async cfg => {
    mockState.savedBrowserSelections.push(cfg)
  },
  savedBrowserSelections: [],
  createNpmAuthBrowserFlow: (onCleanupFailure, opts) => ({
    finished: false,
    succeeded: false,
    onCleanupFailure,
    onBrowserTaskFinished: opts?.onBrowserTaskFinished,
  }),
  finishNpmAuthBrowser: async (flow, code) => {
    flow['finished'] = true
    flow['succeeded'] = code === 0
  },
  openNpmAuthBrowser: async cfg => {
    mockState.openNpmAuthBrowserCalls.push(cfg)
  },
  openNpmAuthBrowserCalls: [],
  verifyExplicitNpmBrowserSelection: async (browserId, account) => {
    mockState.verifiedBrowserSelections.push({ browserId, account })
  },
  verifiedBrowserSelections: [],
  resolveNpmLoginRequestIdentity: async input => ({
    ...input,
    browserId: input['browserId'],
  }),
  withPendingNpmLoginExitCode: async (_identity, op) => await op(),
  installNpmToken: (token, env) => {
    mockState.installedTokens.push({ token, env })
    return true
  },
  installedTokens: [],
  npmWhoamiWithToken: () => undefined,
  persistNpmLoginToken: async tool => {
    mockState.persistedLoginTools.push(tool)
  },
  persistedLoginTools: [],
  resolveNpmAuth: async () => ({
    account: undefined,
    token: undefined,
    source: 'none',
  }),
  storeKeychainNpmToken: async token => {
    mockState.storedKeychainTokens.push(token)
    return true
  },
  storedKeychainTokens: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const RUN_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/npm/auth/run.mts', import.meta.url),
)
const RUN_URL = pathToFileURL(RUN_PATH).href

const URLS = {
  orphanSweep: resolveUrl(
    '../../../../../.vowen/scripts/agent-orphan-sweep.mts',
  ),
  authToken: resolveUrl('../../../../../.vowen/scripts/npm/auth-token.mts'),
  selection: resolveUrl('../../../../../.vowen/scripts/npm/auth/selection.mts'),
  scriptOutput: resolveUrl(
    '../../../../../.vowen/scripts/process/script-output.mts',
  ),
  childProcess: resolveUrl(
    '../../../../../.vowen/scripts/process/child-process.mts',
  ),
  platform: resolveUrl('../../../../../.vowen/scripts/constants/platform.mts'),
  isMain: resolveUrl(
    '../../../../../.vowen/scripts/process/is-main-module.mts',
  ),
  browserFlow: resolveUrl(
    '../../../../../.vowen/scripts/npm/auth-browser-flow.mts',
  ),
  runMain: resolveUrl('../../../../../.vowen/scripts/process/main/run.mts'),
  npmShared: resolveUrl(
    '../../../../../.vowen/scripts/registry/npm/shared.mts',
  ),
  envRewire: resolveUrl('../../../../../.vowen/scripts/env/rewire.mts'),
  pending: resolveUrl('../../../../../.vowen/scripts/npm/auth/pending.mts'),
  credentials: resolveUrl(
    '../../../../../.vowen/scripts/npm/auth/credentials.mts',
  ),
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      for (const [name, targetUrl] of Object.entries(URLS)) {
        if (resolved.url === targetUrl) {
          return { shortCircuit: true, url: `mock:npm-auth-${name}` }
        }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:npm-auth-orphanSweep') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function reapAbandonedAuthFlows() {
            return state.reapAbandonedAuthFlows()
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-authToken') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function readPnpmRegistryToken() {
            return state.readPnpmRegistryToken()
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-selection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function saveExplicitNpmBrowserSelection(cfg) {
            return state.saveExplicitNpmBrowserSelection(cfg)
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-scriptOutput') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'log', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'error', message }),
              group: () => state.logs.push({ level: 'group' }),
              groupEnd: () => state.logs.push({ level: 'groupEnd' }),
            }
          }
          export function scriptStdio(stdio) { return stdio }
          export function writeScriptStderr(chunk) {
            state.stderrWrites.push(Buffer.from(chunk).toString('utf8'))
            return true
          }
          export function writeScriptStdout(chunk) {
            state.stdoutWrites.push(Buffer.from(chunk).toString('utf8'))
            return true
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-childProcess') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options).promise
          }
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function isWin32() { return state.isWin32 }
        `,
      }
    }
    if (url === 'mock:npm-auth-isMain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:npm-auth-browserFlow') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function createNpmAuthBrowserFlow(onCleanupFailure, options) {
            return state.createNpmAuthBrowserFlow(onCleanupFailure, options)
          }
          export function finishNpmAuthBrowser(flow, code) {
            return state.finishNpmAuthBrowser(flow, code)
          }
          export function openNpmAuthBrowser(cfg) {
            return state.openNpmAuthBrowser(cfg)
          }
          export function verifyExplicitNpmBrowserSelection(browserId, account) {
            return state.verifyExplicitNpmBrowserSelection(browserId, account)
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-runMain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-npmShared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function npmScratchCwd() { return state.scratchCwd }
        `,
      }
    }
    if (url === 'mock:npm-auth-envRewire') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function getEnvValue(key) { return state.env[key] }
        `,
      }
    }
    if (url === 'mock:npm-auth-pending') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function resolveNpmLoginRequestIdentity(input) {
            return state.resolveNpmLoginRequestIdentity(input)
          }
          export function withPendingNpmLoginExitCode(identity, op) {
            return state.withPendingNpmLoginExitCode(identity, op)
          }
        `,
      }
    }
    if (url === 'mock:npm-auth-credentials') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthRunMocks')]
          export function installNpmToken(token, env) {
            return state.installNpmToken(token, env)
          }
          export function npmWhoamiWithToken(token, env) {
            return state.npmWhoamiWithToken(token, env)
          }
          export function persistNpmLoginToken(tool) {
            return state.persistNpmLoginToken(tool)
          }
          export function resolveNpmAuth(env, whoami, whoamiWithToken) {
            return state.resolveNpmAuth(env, whoami, whoamiWithToken)
          }
          export function storeKeychainNpmToken(token) {
            return state.storeKeychainNpmToken(token)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const runMod = await import('../../../../../.vowen/scripts/npm/auth/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.env = {}
  mockState.isMainModule = false
  mockState.isWin32 = false
  mockState.logs.length = 0
  mockState.stdoutWrites.length = 0
  mockState.stderrWrites.length = 0
  mockState.scriptArgs = []
  mockState.scratchCwd = os.tmpdir()
  mockState.spawnCalls.length = 0
  mockState.spawnSyncCalls.length = 0
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.emit('exit', 0)
      handle.resolvePromise({ code: 0 })
    })
    return handle
  }
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '' })
  mockState.reapAbandonedAuthFlows = async () => ({ reaped: 0 })
  mockState.readPnpmRegistryToken = () => undefined
  mockState.saveExplicitNpmBrowserSelection = async cfg => {
    mockState.savedBrowserSelections.push(cfg)
  }
  mockState.savedBrowserSelections.length = 0
  mockState.createNpmAuthBrowserFlow = (onCleanupFailure, opts) => ({
    finished: false,
    succeeded: false,
    onCleanupFailure,
    onBrowserTaskFinished: opts?.onBrowserTaskFinished,
  })
  mockState.finishNpmAuthBrowser = async (flow, code) => {
    flow['finished'] = true
    flow['succeeded'] = code === 0
  }
  mockState.openNpmAuthBrowser = async cfg => {
    mockState.openNpmAuthBrowserCalls.push(cfg)
  }
  mockState.openNpmAuthBrowserCalls.length = 0
  mockState.verifyExplicitNpmBrowserSelection = async (browserId, account) => {
    mockState.verifiedBrowserSelections.push({ browserId, account })
  }
  mockState.verifiedBrowserSelections.length = 0
  mockState.resolveNpmLoginRequestIdentity = async input => ({
    ...input,
    browserId: input['browserId'],
  })
  mockState.withPendingNpmLoginExitCode = async (_identity, op) => await op()
  mockState.installNpmToken = (token, env) => {
    mockState.installedTokens.push({ token, env })
    return true
  }
  mockState.installedTokens.length = 0
  mockState.npmWhoamiWithToken = () => undefined
  mockState.persistNpmLoginToken = async tool => {
    mockState.persistedLoginTools.push(tool)
  }
  mockState.persistedLoginTools.length = 0
  mockState.resolveNpmAuth = async () => ({
    account: undefined,
    token: undefined,
    source: 'none',
  })
  mockState.storeKeychainNpmToken = async token => {
    mockState.storedKeychainTokens.push(token)
    return true
  }
  mockState.storedKeychainTokens.length = 0
}

test('module entrypoint invokes runMain with SCRIPT_META when main', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta, runMod.SCRIPT_META)
  resetMocks()
  mockState.scriptArgs = []
  const exitCode = await mockState.runMainCalls[0]?.fn()
  assert.equal(exitCode, 2)
})

test('resolveOpCwd returns injected cwd, scratch dir for cwd-free ops, or undefined', () => {
  resetMocks()
  mockState.scratchCwd = '/tmp/scratch-npm'
  assert.equal(runMod.resolveOpCwd('login', '/custom/dir'), '/custom/dir')
  assert.equal(runMod.resolveOpCwd('login', undefined), '/tmp/scratch-npm')
  assert.equal(runMod.resolveOpCwd('dist-tag', undefined), '/tmp/scratch-npm')
  assert.equal(runMod.resolveOpCwd('publish', undefined), undefined)
  assert.equal(runMod.resolveOpCwd(undefined, undefined), undefined)
})

test('extractNpmAuthUrl handles prompts, ANSI noise, masked URLs, and URL validation', () => {
  assert.equal(
    runMod.extractNpmAuthUrl(
      'No prompt here https://www.npmjs.com/auth/cli/abc',
    ),
    undefined,
  )
  assert.equal(
    runMod.extractNpmAuthUrl('Authenticate your account at: nothing here'),
    undefined,
  )
  assert.equal(
    runMod.extractNpmAuthUrl(
      'Authenticate your account at: https://www.npmjs.com/auth/cli/***',
    ),
    undefined,
  )
  assert.equal(
    runMod.extractNpmAuthUrl(
      '\u001b[32mAuthenticate your account at:\u001b[0m\nhttps://www.npmjs.com/auth/cli/grant_1.2-3',
    ),
    'https://www.npmjs.com/auth/cli/grant_1.2-3',
  )
  assert.equal(
    runMod.extractNpmAuthUrl(
      'Open this URL in your browser to authenticate: https://npmjs.com/login?next=/login/cli/abc123',
    ),
    'https://npmjs.com/login?next=/login/cli/abc123',
  )
  assert.equal(
    runMod.extractNpmAuthUrl('Login at: https://www.npmjs.com/login'),
    'https://www.npmjs.com/login',
  )
  // Invalid URLs before a valid candidate are skipped.
  assert.equal(
    runMod.extractNpmAuthUrl(
      [
        'Login at:',
        'https://[invalid',
        'http://www.npmjs.com/auth/cli/abc',
        'https://evil.com/auth/cli/abc',
        'https://user:pass@www.npmjs.com/auth/cli/abc',
        'https://www.npmjs.com:8443/auth/cli/abc',
        'https://www.npmjs.com/auth/cli/abc#frag',
        'https://www.npmjs.com/auth/cli/abc?q=1',
        'https://www.npmjs.com/other',
        'https://www.npmjs.com/login?foo=1',
        'https://www.npmjs.com/login?next=//evil.com',
        'https://www.npmjs.com/auth/cli/valid-id',
      ].join(' '),
    ),
    'https://www.npmjs.com/auth/cli/valid-id',
  )
})

test('redactNpmAuthOutput, hasOtpFlag, isPnpmWebLogin, resolveAuthTool, buildPtyInvocation, and isPassthrough', () => {
  assert.match(
    runMod.redactNpmAuthOutput('url https://www.npmjs.com/auth/cli/secret-id'),
    /\[redacted npm authentication grant\]/,
  )

  assert.equal(runMod.hasOtpFlag(['publish', '--otp', '123456']), true)
  assert.equal(runMod.hasOtpFlag(['publish', '--otp=123456']), true)
  assert.equal(runMod.hasOtpFlag(['publish']), false)

  assert.equal(runMod.isPnpmWebLogin({ tool: 'pnpm', args: ['login'] }), true)
  assert.equal(runMod.isPnpmWebLogin({ tool: 'npm', args: ['login'] }), false)

  assert.deepEqual(
    runMod.resolveAuthTool(['adduser', '--registry=https://r'], {
      pnpmAvailable: true,
    }),
    { tool: 'pnpm', args: ['login', '--registry=https://r'] },
  )
  assert.deepEqual(
    runMod.resolveAuthTool(['stage', 'list'], { pnpmAvailable: true }),
    { tool: 'pnpm', args: ['stage', 'list'] },
  )
  assert.deepEqual(
    runMod.resolveAuthTool(['login', '--npm'], { pnpmAvailable: true }),
    { tool: 'npm', args: ['login'] },
  )
  assert.deepEqual(
    runMod.resolveAuthTool(['login', '--otp=123456'], { pnpmAvailable: true }),
    { tool: 'npm', args: ['login', '--otp=123456'] },
  )
  assert.deepEqual(
    runMod.resolveAuthTool(['publish'], { pnpmAvailable: true }),
    { tool: 'npm', args: ['publish'] },
  )

  assert.equal(runMod.buildPtyInvocation('win32', ['publish']), undefined)
  assert.deepEqual(
    runMod.buildPtyInvocation('linux', ['publish', "it's"], 'npm'),
    {
      command: 'script',
      args: ['-q', '-c', "'npm' 'publish' 'it'\\''s'", '/dev/null'],
    },
  )
  assert.deepEqual(
    runMod.buildPtyInvocation('darwin', ['publish', '--tag', 'latest'], 'pnpm'),
    {
      command: 'script',
      args: ['-q', '/dev/null', 'pnpm', 'publish', '--tag', 'latest'],
    },
  )

  assert.equal(runMod.isPassthrough({ args: [] }), true)
  assert.equal(runMod.isPassthrough({ args: ['whoami'] }), true)
  assert.equal(runMod.isPassthrough({ args: ['publish', '--otp=1'] }), true)
  assert.equal(runMod.isPassthrough({ args: ['publish'] }), false)
  assert.equal(runMod.isPassthrough({ args: ['stage', 'approve'] }), false)
  assert.equal(runMod.isPassthrough({ args: ['stage', 'reject'] }), false)
  assert.equal(runMod.isPassthrough({ args: ['stage', 'list'] }), true)
  assert.ok(runMod.AUTH_OPERATIONS.includes('publish'))
})

test('resolveNpmAuthBrowserConfig preserves existing browserId or applies resolved fallback', () => {
  const baseConfig = {
    argv: ['login'],
    platform: 'darwin' as const,
    env: {},
  }
  assert.equal(
    runMod.resolveNpmAuthBrowserConfig(baseConfig, undefined),
    baseConfig,
  )
  const withExisting = { ...baseConfig, browserId: 'existing' }
  assert.equal(
    runMod.resolveNpmAuthBrowserConfig(withExisting, 'resolved'),
    withExisting,
  )
  assert.deepEqual(runMod.resolveNpmAuthBrowserConfig(baseConfig, 'resolved'), {
    ...baseConfig,
    browserId: 'resolved',
  })
})

test('runNpmWebAuth handles passthrough success, child error, null exit code, and child rejection', async () => {
  resetMocks()
  mockState.spawnHandler = () => {
    const handle = makeMockChild({ withStreams: false })
    queueMicrotask(() => {
      handle.childProcess.emit('exit', null)
      handle.rejectPromise(new Error('ignored'))
    })
    return handle
  }
  const nullExit = await runMod.runNpmWebAuth({
    argv: ['whoami'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(nullExit, 1)

  mockState.spawnHandler = () => {
    const handle = makeMockChild({ withStreams: false })
    queueMicrotask(() => {
      handle.childProcess.emit('error', new Error('ENOENT'))
    })
    return handle
  }
  const errExit = await runMod.runNpmWebAuth({
    argv: ['publish', '--otp=123456'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(errExit, 1)
})

test('runNpmWebAuth PTY streams stdout/stderr, redacts, opens browser once, and handles win32 + errors', async () => {
  resetMocks()
  const outputs: string[] = []
  let startedCount = 0
  let finishedAccount: string | undefined
  let capturedFlow: Record<string, unknown> | undefined
  let browserResolve!: () => void
  const browserPromise = new Promise<void>(resolve => {
    browserResolve = resolve
  })

  mockState.createNpmAuthBrowserFlow = (onCleanupFailure, opts) => {
    capturedFlow = {
      finished: false,
      succeeded: false,
      onCleanupFailure,
      onBrowserTaskFinished: opts?.onBrowserTaskFinished,
    }
    return capturedFlow
  }
  mockState.openNpmAuthBrowser = async cfg => {
    mockState.openNpmAuthBrowserCalls.push(cfg)
    const onStarted = cfg['onBrowserTaskStarted'] as (() => void) | undefined
    onStarted?.()
    const formatError = cfg['formatError'] as (err: unknown) => string
    assert.match(
      formatError(new Error('bad https://www.npmjs.com/auth/cli/tok')),
      /\[redacted npm authentication grant\]/,
    )
    await browserPromise
  }

  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.stdout?.emit(
        'data',
        Buffer.from('Authenticate your account '),
      )
      handle.childProcess.stdout?.emit(
        'data',
        Buffer.from('at:\nhttps://www.npmjs.com/auth/cli/secret-123\n'),
      )
      // Second URL chunk hits the `if (opened) return` branch.
      handle.childProcess.stdout?.emit('data', Buffer.from('polling...'))
      handle.childProcess.stderr?.emit('data', Buffer.from('warn '))
      handle.childProcess.stderr?.emit('data', Buffer.from('line\ntail'))
      browserResolve()
      queueMicrotask(() => {
        // Trigger both exit and duplicate error/exit to cover `if (flow.finished) return`.
        handle.childProcess.emit('exit', 0)
        handle.childProcess.emit('exit', 1)
        handle.childProcess.emit('error', new Error('late'))
        handle.rejectPromise(new Error('ignored'))
      })
    })
    return handle
  }

  const code = await runMod.runNpmWebAuth({
    browserId: 'chrome-1',
    publishContext: { taskName: 'publish-pkg' } as never,
    argv: ['publish'],
    platform: 'darwin',
    env: {},
    output: chunk => outputs.push(Buffer.from(chunk).toString('utf8')),
    onBrowserTaskStarted: () => {
      startedCount += 1
    },
    onBrowserTaskFinished: account => {
      finishedAccount = account
    },
  })

  assert.equal(code, 0)
  assert.equal(startedCount, 1)
  assert.equal(mockState.openNpmAuthBrowserCalls.length, 1)
  assert.equal(
    mockState.openNpmAuthBrowserCalls[0]?.['taskName'],
    'publish-pkg',
  )
  assert.equal(mockState.openNpmAuthBrowserCalls[0]?.['browserId'], 'chrome-1')
  assert.equal(capturedFlow?.['browserWorkFinished'], true)
  const joinedOut = outputs.join('')
  assert.match(joinedOut, /\[redacted npm authentication grant\]/)
  assert.match(joinedOut, /polling\.\.\./)
  assert.deepEqual(mockState.stderrWrites, ['warn line\n', 'tail'])

  // Invoke cleanup failure and task finished callbacks on flow.
  assert.ok(capturedFlow)
  ;(capturedFlow['onCleanupFailure'] as () => void)()
  ;(capturedFlow['onBrowserTaskFinished'] as (a?: string) => void)('alice')
  assert.equal(finishedAccount, 'alice')
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' && l.message?.includes('cleanup was not confirmed'),
    ),
  )

  // Also cover writeScriptStdout (no config.output), NPM_WEB_AUTH_NO_OPEN, win32 (no script),
  // child error -> finish(1), and null exit code -> finish(1).
  resetMocks()
  mockState.env['NPM_WEB_AUTH_NO_OPEN'] = '1'
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.stdout?.emit(
        'data',
        Buffer.from('Login at: https://www.npmjs.com/login\ntrailer'),
      )
      handle.childProcess.emit('error', new Error('boom'))
    })
    return handle
  }
  const winErrCode = await runMod.runNpmWebAuth({
    argv: ['publish'],
    platform: 'win32',
    env: {},
  })
  assert.equal(winErrCode, 1)
  assert.equal(mockState.openNpmAuthBrowserCalls.length, 0)
  assert.equal(mockState.spawnCalls[0]?.command, 'npm')
  assert.ok(mockState.stdoutWrites.some(s => s.includes('trailer')))

  // Cover exit(null) inside runUnderPty.
  mockState.spawnHandler = () => {
    const handle = makeMockChild({ withStreams: false })
    queueMicrotask(() => {
      handle.childProcess.emit('exit', null)
    })
    return handle
  }
  const nullPtyCode = await runMod.runNpmWebAuth({
    argv: ['deprecate', 'pkg@1.0.0', 'bad'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(nullPtyCode, 1)
})

test('runNpmWebAuth login: already authenticated shortcut, pnpm bridge success, and fallback to npm', async () => {
  // 1. Already authenticated shortcut (matchingNpmIdentity returns 'alice')
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (args[0] === 'whoami') {
      return { status: 0, stdout: 'alice\n' }
    }
    return { status: 0, stdout: '' }
  }
  const alreadyCode = await runMod.runNpmWebAuth({
    argv: ['login'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(alreadyCode, 0)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.deepEqual(mockState.persistedLoginTools, ['pnpm'])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message === 'npm and pnpm are already authenticated as alice.',
    ),
  )

  // 2. pnpm login succeeds, npm whoami initially mismatches, bridge succeeds -> remembers browser
  resetMocks()
  let bridged = false
  mockState.readPnpmRegistryToken = () => 'tok-123'
  mockState.resolveNpmLoginRequestIdentity = async input => ({
    ...input,
    browserId: 'resolved-br',
  })
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'bot\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      return bridged
        ? { status: 0, stdout: 'bot\n' }
        : { status: 1, stdout: '' }
    }
    if (cmd === 'pnpm' && args[0] === 'config') {
      return { status: 0, stdout: '' }
    }
    if (cmd === 'npm' && args[0] === 'config') {
      bridged = true
      return { status: 0, stdout: '' }
    }
    return { status: 0, stdout: '' }
  }
  mockState.openNpmAuthBrowser = async cfg => {
    mockState.openNpmAuthBrowserCalls.push(cfg)
    ;(cfg['onBrowserTaskStarted'] as (() => void) | undefined)?.()
  }
  mockState.finishNpmAuthBrowser = async (flow, code) => {
    flow['finished'] = true
    flow['succeeded'] = code === 0
    ;(flow['onBrowserTaskFinished'] as ((a?: string) => void) | undefined)?.(
      'bot',
    )
  }
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.stdout?.emit(
        'data',
        Buffer.from('Login at: https://www.npmjs.com/login\n'),
      )
      handle.childProcess.emit('exit', 0)
    })
    return handle
  }

  const bridgedCode = await runMod.runNpmWebAuth({
    argv: ['login'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(bridgedCode, 0)
  assert.equal(mockState.savedBrowserSelections.length, 1)
  assert.deepEqual(mockState.savedBrowserSelections[0], {
    browserId: 'resolved-br',
    account: 'bot',
    verified: true,
    browserTaskStarted: true,
    browserTaskFinished: true,
    browserAccount: 'bot',
  })
  assert.ok(
    mockState.logs.some(l =>
      l.message?.includes("bridged pnpm's registry token"),
    ),
  )

  // 3. pnpm login succeeds, bridge fails -> falls back to npm login
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'bot\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      // Initial matchingNpmIdentity check + bridge check return dead; after fallback npm login return bot.
      return mockState.spawnCalls.length >= 2
        ? { status: 0, stdout: 'bot\n' }
        : { status: 1, stdout: '' }
    }
    if (cmd === 'pnpm' && args[0] === 'config') {
      return { status: 0, stdout: 'undefined\n' }
    }
    return { status: 1, stdout: '' }
  }
  const fallbackCode = await runMod.runNpmWebAuth({
    reauthenticate: true,
    argv: ['login'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(fallbackCode, 0)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.ok(
    mockState.logs.some(l =>
      l.message?.includes("running npm's own web login"),
    ),
  )
})

test('verifyNpmLoginIdentity, reportLoginFailure, and rememberVerifiedNpmLoginBrowser branches', async () => {
  // Login fails (non-zero exit) with live user in pnpm
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'carol\n' }
    }
    return { status: 1, stdout: '' }
  }
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.emit('exit', 2)
    })
    return handle
  }
  const failCode = await runMod.runNpmWebAuth({
    reauthenticate: true,
    argv: ['login'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(failCode, 2)
  assert.deepEqual(mockState.persistedLoginTools, [])
  assert.ok(mockState.logs.some(l => l.message?.includes('answering as carol')))

  // Login exits 0 via npm (--npm), but whoami still undefined -> returns 1 and reports no live credential
  resetMocks()
  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  const ghostCode = await runMod.runNpmWebAuth({
    argv: ['login', '--npm'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(ghostCode, 1)
  assert.ok(mockState.logs.some(l => l.message?.includes('no live credential')))

  // Login succeeds via pnpm, browser task started & finished, npm whoami undefined -> falls back to pnpm whoami
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      // Wait: if matchingNpmIdentity runs on non-reauth login, npm whoami is 1 so it proceeds;
      // then bridgePnpmLoginIdentity checks npm === pnpm -> mismatch -> tries bridge -> fails -> fallback npm login!
      // To hit rememberVerifiedNpmLoginBrowser directly with npm=undefined and pnpm='dave',
      // make whoami('npm') === whoami('pnpm') in bridge check? No, if both equal, bridge returns undefined,
      // then rememberVerifiedNpmLoginBrowser calls whoami('npm') ?? whoami('pnpm').
      // So have npm whoami return undefined on call 3 (rememberVerifiedNpmLoginBrowser) after returning 'dave' on call 2 (bridge check).
      return { status: 0, stdout: 'dave\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      const npmCalls = mockState.spawnSyncCalls.filter(
        c => c.command === 'npm' && c.args[0] === 'whoami',
      ).length
      // Call 1 (bridge check): return dave so bridge is skipped; Call 2 (rememberVerifiedNpmLoginBrowser): return failure so pnpm fallback is used.
      return npmCalls === 1
        ? { status: 0, stdout: 'dave\n' }
        : { status: 1, stdout: '' }
    }
    return { status: 0, stdout: '' }
  }
  mockState.openNpmAuthBrowser = async cfg => {
    mockState.openNpmAuthBrowserCalls.push(cfg)
    ;(cfg['onBrowserTaskStarted'] as (() => void) | undefined)?.()
  }
  mockState.finishNpmAuthBrowser = async (flow, code) => {
    flow['finished'] = true
    flow['succeeded'] = code === 0
    ;(flow['onBrowserTaskFinished'] as ((a?: string) => void) | undefined)?.(
      'dave',
    )
  }
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.stdout?.emit(
        'data',
        Buffer.from('Login at: https://www.npmjs.com/login\n'),
      )
      handle.childProcess.emit('exit', 0)
    })
    return handle
  }
  const verifiedCode = await runMod.runNpmWebAuth({
    reauthenticate: true,
    argv: ['login'],
    platform: 'darwin',
    env: {},
  })
  assert.equal(verifiedCode, 0)
  assert.equal(mockState.savedBrowserSelections.length, 1)
  assert.equal(
    (mockState.savedBrowserSelections[0] as Record<string, unknown>)['account'],
    'dave',
  )
})

test('syncNpmAuthCredentials covers missing pnpm, matching, bridged, and mismatch paths', () => {
  // 1. pnpm has no account
  resetMocks()
  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  assert.equal(runMod.syncNpmAuthCredentials({}), 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message?.includes('pnpm has no authenticated account'),
    ),
  )

  // 2. npm already matches pnpm
  resetMocks()
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: 'alice\n' })
  assert.equal(runMod.syncNpmAuthCredentials({}), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message === 'npm and pnpm are authenticated as alice.',
    ),
  )

  // 3. npm mismatches, bridge reads stdout token & succeeds
  resetMocks()
  let setRan = false
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'alice\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      return setRan
        ? { status: 0, stdout: 'alice\n' }
        : { status: 0, stdout: 'old\n' }
    }
    if (cmd === 'pnpm' && args[0] === 'config') {
      return { status: 0, stdout: 'npm_tok_from_stdout\n' }
    }
    if (cmd === 'npm' && args[0] === 'config') {
      setRan = true
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(runMod.syncNpmAuthCredentials({}), 0)

  // 4. bridge throws or fails -> mismatch error
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'alice\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'old\n' }
    }
    throw new Error('spawnSync exploded')
  }
  assert.equal(runMod.syncNpmAuthCredentials({}), 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message?.includes('does not match the authenticated pnpm account'),
    ),
  )

  // 5. bridge reads null stdout and fails
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'alice\n' }
    }
    if (cmd === 'npm' && args[0] === 'whoami') {
      return { status: 0, stdout: 'old\n' }
    }
    return { status: 0, stdout: undefined }
  }
  assert.equal(runMod.syncNpmAuthCredentials({}), 1)
})

test('whoamiOf and pnpmOnPath handle throw and empty output cases', async () => {
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      throw new Error('pnpm missing')
    }
    if (cmd === 'pnpm' && args[0] === 'whoami') {
      return { status: 0, stdout: '   \n  ' }
    }
    throw new Error('whoami exploded')
  }
  assert.equal(runMod.syncNpmAuthCredentials({}), 1)
  // Trigger pnpmOnPath() catch and whoamiOf() catch via runNpmWebAuth.
  assert.equal(
    await runMod.runNpmWebAuth({
      argv: ['login'],
      platform: 'darwin',
      env: {},
    }),
    1,
  )
  // Also cover status: 0 with stdout: undefined in whoamiOf.
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: undefined })
  assert.equal(runMod.syncNpmAuthCredentials({}), 1)
})

test('ensureNpmAuth covers reaped flows, keychain errors, recovered credentials, and CLI web auth', async () => {
  // 1. Reaped > 0, keychainReadError (with status), recovered non-keychain token, browserId verified
  resetMocks()
  mockState.reapAbandonedAuthFlows = async () => ({ reaped: 2 })
  mockState.resolveNpmAuth = async (_env, whoami, whoamiWithToken) => {
    // Exercise passed callbacks too.
    whoami('npm', {})
    whoamiWithToken('t', {})
    return {
      account: 'alice',
      keychainReadError: { status: 55 },
      token: 'tok-1p',
      source: '1Password',
    }
  }
  const code1 = await runMod.ensureNpmAuth({ browserId: 'br-9' })
  assert.equal(code1, 0)
  assert.deepEqual(mockState.verifiedBrowserSelections, [
    { browserId: 'br-9', account: 'alice' },
  ])
  assert.equal(mockState.installedTokens.length, 1)
  assert.deepEqual(mockState.storedKeychainTokens, ['tok-1p'])
  assert.ok(mockState.logs.some(l => l.message?.includes('reaped 2')))
  assert.ok(
    mockState.logs.some(l => l.message?.includes('native exit status 55')),
  )

  // 2. Recovered keychain token (source === 'keychain' skips storeKeychainNpmToken), keychainReadError without status
  resetMocks()
  mockState.resolveNpmAuth = async () => ({
    account: 'bob',
    keychainReadError: {},
    token: 'tok-kc',
    source: 'keychain',
  })
  const code2 = await runMod.ensureNpmAuth()
  assert.equal(code2, 0)
  assert.equal(mockState.installedTokens.length, 1)
  assert.deepEqual(mockState.storedKeychainTokens, [])
  assert.ok(
    mockState.logs.some(l => l.message?.includes('native exit status unknown')),
  )

  // 3. Recovered ambient account with no token
  resetMocks()
  mockState.resolveNpmAuth = async () => ({
    account: 'carol',
    token: undefined,
    source: 'ambient config',
  })
  assert.equal(await runMod.ensureNpmAuth(), 0)
  assert.equal(mockState.installedTokens.length, 0)

  // 4. No live credential -> CLI web auth succeeds -> persists token
  resetMocks()
  mockState.spawnSyncHandler = (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === '--version') {
      return { status: 0 }
    }
    if (args[0] === 'whoami') {
      return { status: 0, stdout: 'dave\n' }
    }
    return { status: 0, stdout: '' }
  }
  assert.equal(await runMod.ensureNpmAuth(), 0)
  assert.deepEqual(mockState.persistedLoginTools, ['pnpm'])

  // 5. No live credential -> CLI web auth fails
  resetMocks()
  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '' })
  mockState.spawnHandler = () => {
    const handle = makeMockChild()
    queueMicrotask(() => {
      handle.childProcess.emit('exit', 3)
    })
    return handle
  }
  assert.equal(await runMod.ensureNpmAuth(), 3)
  assert.ok(
    mockState.logs.some(
      l => l.message === 'npm CLI web auth did not complete.',
    ),
  )
})

test('main dispatches status, usage, login, stage policy error, and other npm ops', async () => {
  // 1. status: authenticated with keychainReadError (status undefined)
  resetMocks()
  mockState.scriptArgs = ['status']
  mockState.resolveNpmAuth = async () => ({
    account: 'alice',
    keychainReadError: {},
    token: undefined,
    source: 'ambient config',
  })
  assert.equal(await runMod.main(), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message === 'npm is authenticated as alice (ambient config).',
    ),
  )

  // 2. status: unauthenticated with keychainReadError (numeric status)
  resetMocks()
  mockState.scriptArgs = ['status']
  mockState.resolveNpmAuth = async () => ({
    account: undefined,
    keychainReadError: { status: 9 },
    token: undefined,
    source: 'none',
  })
  assert.equal(await runMod.main(), 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message?.includes('status 9'),
    ),
  )
  assert.ok(
    mockState.logs.some(l => l.message?.includes('npm is not authenticated')),
  )

  // 3. empty argv -> usage, exit 2
  resetMocks()
  mockState.scriptArgs = []
  assert.equal(await runMod.main(), 2)
  assert.ok(mockState.logs.some(l => l.message?.includes('Usage: npm-auth')))

  // 4. login with and without --browser-id
  resetMocks()
  mockState.scriptArgs = ['login', '--browser-id', 'br-1']
  mockState.resolveNpmAuth = async () => ({
    account: 'alice',
    token: undefined,
    source: 'ambient config',
  })
  assert.equal(await runMod.main(), 0)
  assert.equal(mockState.verifiedBrowserSelections[0]?.browserId, 'br-1')

  resetMocks()
  mockState.scriptArgs = ['login']
  mockState.resolveNpmAuth = async () => ({
    account: 'alice',
    token: undefined,
    source: 'ambient config',
  })
  assert.equal(await runMod.main(), 0)

  // 5. stage approve / reject throws policy error
  resetMocks()
  mockState.scriptArgs = ['stage', 'approve']
  await assert.rejects(
    () => runMod.main(),
    /Stage writes require the release policy/,
  )

  resetMocks()
  mockState.scriptArgs = ['stage', 'reject']
  await assert.rejects(
    () => runMod.main(),
    /Stage writes require the release policy/,
  )

  // 6. other op with and without --browser-id
  resetMocks()
  mockState.scriptArgs = ['--browser-id=br-2', 'whoami']
  assert.equal(await runMod.main(), 0)

  resetMocks()
  mockState.scriptArgs = ['whoami']
  assert.equal(await runMod.main(), 0)
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-auth-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /the ONE npm auth entry/)
})
