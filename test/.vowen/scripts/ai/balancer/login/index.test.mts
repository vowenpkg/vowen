import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { LoginProvider } from '../../../../../../.vowen/scripts/ai/balancer/login/index.mts'

interface FakeChildProcess {
  kill: (signal?: NodeJS.Signals | number) => boolean
  stdin?: EventEmitter & { end: (data: string) => void }
}

type FakeChildPromise = Promise<{
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  process: FakeChildProcess
}> & {
  process: FakeChildProcess
}

interface LoginMockState {
  authorizeCopilot?: (options: {
    signal: AbortSignal
    present: (info: { code: string; expiresAt: number }) => Promise<void>
  }) => Promise<unknown>
  authorizeFireworks?: (options: {
    signal: AbortSignal
    present: (url: string) => Promise<void>
    chooseAccount: (accounts: readonly string[]) => Promise<string>
  }) => Promise<unknown>
  enterDeviceCodeInBrowser?: (
    code: string,
    options: { deadline: number; signal: AbortSignal },
  ) => Promise<boolean>
  getEnvValue?: (key: string) => string | undefined
  getScriptArgs?: () => string[]
  resolveManagedAiClient?: (command: string) => string | undefined
  saveFireworksCredential?: (credential: unknown) => Promise<void>
  spawn?: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => FakeChildPromise
  stderrWrites: string[]
  stdoutWrites: string[]
  verifyTypeSafeProviderApiKey?: (key: string) => Promise<void>
  withBrowserAuthNavigation?: <T>(
    taskName: string,
    run: (open: (url: string) => Promise<void>) => Promise<T>,
    options: { allowedOrigins: readonly string[] },
  ) => Promise<T>
  writeManagedCatalogCredential?: (id: string, key: string) => Promise<void>
}

const MOCK_KEY = Symbol.for('vowen.balancer-login.test.mocks')
const mockState: LoginMockState = {
  stderrWrites: [],
  stdoutWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'ai/balancer/login/index.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_URLS = new Map<string, string>([
  [
    scriptUrl('process/script-output.mts'),
    'vowen-mock://login/script-output.mts',
  ],
  [
    scriptUrl('process/child-process.mts'),
    'vowen-mock://login/child-process.mts',
  ],
  [scriptUrl('auth/resolve.mts'), 'vowen-mock://login/auth-resolve.mts'],
  [scriptUrl('ai/copilot/login.mts'), 'vowen-mock://login/copilot-login.mts'],
  [
    scriptUrl('setup/ai-clients/tools.mts'),
    'vowen-mock://login/ai-client-tools.mts',
  ],
  [
    scriptUrl('ai/fireworks/login.mts'),
    'vowen-mock://login/fireworks-login.mts',
  ],
  [
    scriptUrl('ai/fireworks/store.mts'),
    'vowen-mock://login/fireworks-store.mts',
  ],
  [
    scriptUrl('ai/browser/auth-navigation.mts'),
    'vowen-mock://login/auth-navigation.mts',
  ],
  [
    scriptUrl('registry/gh-device-code.mts'),
    'vowen-mock://login/gh-device-code.mts',
  ],
  [
    scriptUrl('ai/balancer/typesafe/client.mts'),
    'vowen-mock://login/typesafe-client.mts',
  ],
  [scriptUrl('paths/runtime.mts'), 'vowen-mock://login/paths-runtime.mts'],
])

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'vowen-mock://login/script-output.mts',
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
const loggerProxy = {
  ...real.getScriptLogger(),
  write(chunk) {
    state.stdoutWrites.push(String(chunk))
    return true
  },
  stderr: {
    write(chunk) {
      state.stderrWrites.push(String(chunk))
      return true
    },
  },
}
export function getScriptArgs() {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs()
}
export function getScriptLogger() {
  return loggerProxy
}
`,
  ],
  [
    'vowen-mock://login/child-process.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export function spawn(command, args, options) {
  if (!state.spawn) {
    throw new Error('Unexpected unmocked spawn: ' + command)
  }
  return state.spawn(command, args, options)
}
`,
  ],
  [
    'vowen-mock://login/auth-resolve.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function writeManagedCatalogCredential(id, key) {
  if (state.writeManagedCatalogCredential) {
    return state.writeManagedCatalogCredential(id, key)
  }
}
`,
  ],
  [
    'vowen-mock://login/copilot-login.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function authorizeCopilot(options) {
  return state.authorizeCopilot
    ? state.authorizeCopilot(options)
    : { token: 'default-copilot' }
}
`,
  ],
  [
    'vowen-mock://login/ai-client-tools.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export function resolveManagedAiClient(command) {
  return state.resolveManagedAiClient ? state.resolveManagedAiClient(command) : undefined
}
`,
  ],
  [
    'vowen-mock://login/fireworks-login.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export const FIREWORKS_OAUTH_ORIGIN = 'https://fireworks.auth.us-west-2.amazoncognito.com'
export async function authorizeFireworks(options) {
  return state.authorizeFireworks
    ? state.authorizeFireworks(options)
    : { apiKey: 'fw-default' }
}
`,
  ],
  [
    'vowen-mock://login/fireworks-store.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function saveFireworksCredential(credential) {
  if (state.saveFireworksCredential) {
    return state.saveFireworksCredential(credential)
  }
}
`,
  ],
  [
    'vowen-mock://login/auth-navigation.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function withBrowserAuthNavigation(taskName, run, options) {
  if (state.withBrowserAuthNavigation) {
    return state.withBrowserAuthNavigation(taskName, run, options)
  }
  return run(async () => {})
}
`,
  ],
  [
    'vowen-mock://login/gh-device-code.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function enterDeviceCodeInBrowser(code, options) {
  return state.enterDeviceCodeInBrowser
    ? state.enterDeviceCodeInBrowser(code, options)
    : true
}
`,
  ],
  [
    'vowen-mock://login/typesafe-client.mts',
    `
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export async function verifyTypeSafeProviderApiKey(key) {
  if (state.verifyTypeSafeProviderApiKey) {
    return state.verifyTypeSafeProviderApiKey(key)
  }
}
`,
  ],
  [
    'vowen-mock://login/paths-runtime.mts',
    `
import * as real from '${scriptUrl('paths/runtime.mts')}'
const state = globalThis[Symbol.for('vowen.balancer-login.test.mocks')]
export function getEnvValue(key) {
  return state.getEnvValue ? state.getEnvValue(key) : real.getEnvValue(key)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = MOCK_URLS.get(resolved.url)
      if (mockUrl) {
        return { ...resolved, shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  connectProvider,
  LOGIN_PROVIDERS,
  main,
  parseLoginArgs,
  promptLoginChoice,
  readLoginKey,
  runLoginCommand,
  selectLoginRequest,
  validateApiKey,
} = await import('../../../../../../.vowen/scripts/ai/balancer/login/index.mts')

function withFakeStdin<T>(
  isTTY: boolean,
  fn: (stream: PassThrough & { isTTY: boolean }) => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')
  const stderrMock = mock.method(process.stderr, 'write', () => true)
  const stream = new PassThrough() as PassThrough & { isTTY: boolean }
  stream.isTTY = isTTY
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: stream,
  })
  return fn(stream).finally(() => {
    stderrMock.mock.restore()
    if (original) {
      Object.defineProperty(process, 'stdin', original)
    }
  })
}

function makeFakeChild(
  resolveWith: (controls: {
    emitStdinError: (error: Error) => void
    stdinData: () => string
    resolve: (code: number | null) => void
    reject: (error: Error) => void
  }) => void,
  options: { withStdin?: boolean | undefined } = {},
): {
  promise: FakeChildPromise
  kills: Array<NodeJS.Signals | number | undefined>
} {
  const kills: Array<NodeJS.Signals | number | undefined> = []
  let written = ''
  const stdin =
    options.withStdin === false
      ? undefined
      : Object.assign(new EventEmitter(), {
          end(data: string) {
            written += data
          },
        })
  const proc: FakeChildProcess = {
    kill(signal) {
      kills.push(signal)
      return true
    },
    ...(stdin ? { stdin } : {}),
  }
  let resolvePromise!: (value: {
    code: number | null
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
    process: FakeChildProcess
  }) => void
  let rejectPromise!: (error: Error) => void
  const promise = new Promise<{
    code: number | null
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
    process: FakeChildProcess
  }>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  }) as FakeChildPromise
  Object.defineProperty(promise, 'process', { value: proc })

  queueMicrotask(() => {
    resolveWith({
      emitStdinError: error => {
        stdin?.emit('error', error)
      },
      stdinData: () => written,
      resolve: code =>
        resolvePromise({
          code,
          signal: null,
          stdout: '',
          stderr: '',
          process: proc,
        }),
      reject: rejectPromise,
    })
  })
  return { promise, kills }
}

function invokeAddedSignalListeners(
  signal: NodeJS.Signals,
  before: ReadonlySet<(...args: unknown[]) => void>,
): number {
  const current = process.listeners(signal) as Array<
    (...args: unknown[]) => void
  >
  let count = 0
  for (const listener of current) {
    if (!before.has(listener)) {
      listener(signal)
      count += 1
    }
  }
  return count
}

describe('balancer login', () => {
  beforeEach(() => {
    mockState.authorizeCopilot = undefined
    mockState.authorizeFireworks = undefined
    mockState.enterDeviceCodeInBrowser = undefined
    mockState.getEnvValue = undefined
    mockState.getScriptArgs = undefined
    mockState.resolveManagedAiClient = undefined
    mockState.saveFireworksCredential = undefined
    mockState.spawn = undefined
    mockState.stderrWrites.length = 0
    mockState.stdoutWrites.length = 0
    mockState.verifyTypeSafeProviderApiKey = undefined
    mockState.withBrowserAuthNavigation = undefined
    mockState.writeManagedCatalogCredential = undefined
  })

  it('parses login arguments and validates provider/method/stdin combinations', () => {
    assert.equal(parseLoginArgs([]), undefined)
    assert.equal(parseLoginArgs(['list']), undefined)
    assert.equal(parseLoginArgs(['login']), undefined)

    const fireworksAlias = parseLoginArgs(['fireworks'])
    assert.equal(fireworksAlias?.provider.id, 'fireworks-ai')
    assert.equal(fireworksAlias?.method, 'browser')
    assert.equal(fireworksAlias?.stdin, false)

    const explicit = parseLoginArgs([
      'login',
      'openai',
      '--method',
      'key',
      '--stdin',
    ])
    assert.equal(explicit?.provider.id, 'openai')
    assert.equal(explicit?.method, 'key')
    assert.equal(explicit?.stdin, true)

    const anthropicStdin = parseLoginArgs(['anthropic', '--stdin'])
    assert.equal(anthropicStdin?.provider.id, 'anthropic')
    assert.equal(anthropicStdin?.method, 'key')
    assert.equal(anthropicStdin?.stdin, true)

    assert.throws(
      () => parseLoginArgs(['--stdin']),
      /Expected one provider\. API keys must not be passed in arguments\./,
    )
    assert.throws(
      () => parseLoginArgs(['openai', 'anthropic']),
      /Expected one provider\. API keys must not be passed in arguments\./,
    )
    assert.throws(
      () => parseLoginArgs(['no-such-provider']),
      /Unknown provider\. Run ai-balancer:auth list\./,
    )
    assert.throws(
      () => parseLoginArgs(['openai', '--stdin']),
      /--stdin requires --method key\./,
    )
    assert.throws(
      () => parseLoginArgs(['typesafe', '--stdin']),
      /TypeSafe key enrollment requires hidden terminal input\./,
    )
  })

  it('prompts for choices by number, label, abort signal, and SIGINT', async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    await assert.rejects(
      promptLoginChoice('Select', ['a', 'b'], { signal: preAborted.signal }),
      /Login cancelled\./,
    )

    await withFakeStdin(true, async stdin => {
      const promise = promptLoginChoice('Select provider', ['alpha', 'beta'])
      queueMicrotask(() => {
        stdin.write('2\n')
      })
      const selected = await promise
      assert.equal(selected, 'beta')
      const stderrText = mockState.stderrWrites.join('')
      assert.match(stderrText, /1\. alpha/)
      assert.match(stderrText, /2\. beta/)
    })

    await withFakeStdin(true, async stdin => {
      const promise = promptLoginChoice('Select provider', ['alpha', 'beta'])
      queueMicrotask(() => {
        stdin.write('  custom-id  \n')
      })
      assert.equal(await promise, 'custom-id')
    })

    await withFakeStdin(true, async () => {
      const controller = new AbortController()
      const promise = promptLoginChoice('Select provider', ['alpha'], {
        signal: controller.signal,
      })
      setTimeout(() => controller.abort(), 5)
      await assert.rejects(promise, /Login cancelled\./)
    })

    await withFakeStdin(true, async stdin => {
      const promise = promptLoginChoice('Select provider', ['alpha'])
      setTimeout(() => stdin.write('\x03'), 5)
      await assert.rejects(promise, /Login cancelled\./)
    })
  })

  it('selects login request interactively and rejects unknown selections', async () => {
    const chosen = await selectLoginRequest({
      choose: async () => 'anthropic',
    })
    assert.equal(chosen.provider.id, 'anthropic')
    assert.equal(chosen.method, 'key')
    assert.equal(chosen.stdin, false)

    await assert.rejects(
      selectLoginRequest({
        choose: async () => 'unknown-id',
      }),
      /Unknown provider selection\./,
    )

    await withFakeStdin(true, async stdin => {
      const promise = selectLoginRequest()
      queueMicrotask(() => stdin.write('3\n'))
      const result = await promise
      assert.equal(result.provider.id, LOGIN_PROVIDERS[2]?.id)
    })
  })

  it('validates API keys and rejects empty, whitespace, control, or oversized keys', () => {
    assert.equal(validateApiKey('  sk-valid-key  '), 'sk-valid-key')
    assert.throws(
      () => validateApiKey('   '),
      /Expected one nonempty API key without whitespace\./,
    )
    assert.throws(
      () => validateApiKey('sk has space'),
      /Expected one nonempty API key without whitespace\./,
    )
    assert.throws(
      () => validateApiKey('sk\x00ctrl'),
      /Expected one nonempty API key without whitespace\./,
    )
    assert.throws(
      () => validateApiKey('k'.repeat(16_385)),
      /Expected one nonempty API key without whitespace\./,
    )
  })

  it('reads API keys from piped stdin and hidden TTY prompts', async () => {
    await withFakeStdin(true, async () => {
      await assert.rejects(readLoginKey(true), /--stdin requires piped input\./)
    })

    await withFakeStdin(false, async () => {
      await assert.rejects(
        readLoginKey(false),
        /Use --stdin to read an API key from a pipe\./,
      )
    })

    await withFakeStdin(false, async stdin => {
      const promise = readLoginKey(true)
      stdin.write('  sk-from-pipe  \n')
      stdin.end()
      assert.equal(await promise, 'sk-from-pipe')
    })

    await withFakeStdin(false, async stdin => {
      const promise = readLoginKey(true)
      stdin.write('x'.repeat(16_387))
      stdin.end()
      await assert.rejects(promise, /API key input is too long\./)
    })

    await withFakeStdin(true, async stdin => {
      const promise = readLoginKey(false)
      setTimeout(() => stdin.write('sk-hidden-secret\n'), 5)
      assert.equal(await promise, 'sk-hidden-secret')
      const stderrText = mockState.stderrWrites.join('')
      assert.match(stderrText, /API key \(hidden\): /)
      assert.ok(!stderrText.includes('sk-hidden-secret'))
    })

    await withFakeStdin(true, async stdin => {
      const promise = readLoginKey(false)
      setTimeout(() => stdin.write('\x03'), 5)
      await assert.rejects(promise, /Login cancelled\./)
    })
  })

  it('runs vendor login commands, pipes keys, forwards signals, and redacts errors', async () => {
    await assert.rejects(
      runLoginCommand('codex', ['login']),
      /codex browser login is unavailable/,
    )

    const seenSpawns: Array<{
      command: string
      args: readonly string[]
      options: Record<string, unknown>
    }> = []
    mockState.resolveManagedAiClient = cmd => `/managed/${cmd}`
    mockState.spawn = (command, args, options) => {
      seenSpawns.push({ command, args, options })
      const { promise } = makeFakeChild(({ resolve }) => resolve(0), {
        withStdin: false,
      })
      return promise
    }
    await runLoginCommand('codex', ['login', '--device-auth'])
    assert.deepEqual(seenSpawns, [
      {
        command: '/managed/codex',
        args: ['login', '--device-auth'],
        options: { stdio: 'inherit', throws: false },
      },
    ])

    mockState.resolveManagedAiClient = () => undefined
    const beforeSigint = new Set(
      process.listeners('SIGINT') as Array<(...args: unknown[]) => void>,
    )
    const beforeSigterm = new Set(
      process.listeners('SIGTERM') as Array<(...args: unknown[]) => void>,
    )
    let capturedStdin = ''
    let recordedKills: Array<NodeJS.Signals | number | undefined> = []
    mockState.spawn = (command, args, options) => {
      seenSpawns.push({ command, args, options })
      const fake = makeFakeChild(({ stdinData, resolve }) => {
        const sigintFired = invokeAddedSignalListeners('SIGINT', beforeSigint)
        const sigtermFired = invokeAddedSignalListeners(
          'SIGTERM',
          beforeSigterm,
        )
        assert.equal(sigintFired, 1)
        assert.equal(sigtermFired, 1)
        capturedStdin = stdinData()
        resolve(0)
      })
      recordedKills = fake.kills
      return fake.promise
    }
    await runLoginCommand('codex', ['login', '--with-api-key'], {
      input: 'sk-openai-123',
    })
    assert.equal(capturedStdin, 'sk-openai-123\n')
    assert.deepEqual(recordedKills, ['SIGINT', 'SIGTERM'])

    mockState.spawn = () => {
      const fake = makeFakeChild(({ resolve }) => resolve(1))
      return fake.promise
    }
    await assert.rejects(
      runLoginCommand('codex', ['login', '--with-api-key'], {
        input: 'sk-fail',
      }),
      /codex login did not complete\. Check installation and retry\./,
    )

    mockState.spawn = () => {
      const fake = makeFakeChild(({ emitStdinError, resolve }) => {
        emitStdinError(new Error('EPIPE'))
        resolve(0)
      })
      return fake.promise
    }
    await assert.rejects(
      runLoginCommand('codex', ['login', '--with-api-key'], {
        input: 'sk-epipe',
      }),
      /codex login did not complete\. Check installation and retry\./,
    )
  })

  it('connects github-copilot with injected and default dependencies and handles abort/failure', async () => {
    const copilotProvider = LOGIN_PROVIDERS.find(
      p => p.id === 'github-copilot',
    )!
    const stored: Array<{ slot: string; key: string }> = []
    const baseDeps = {
      readKey: async () => 'unused',
      command: async () => undefined,
      store: async (slot: string, key: string) => {
        stored.push({ slot, key })
      },
    }

    const beforeSigint = new Set(
      process.listeners('SIGINT') as Array<(...args: unknown[]) => void>,
    )
    let observedAborted = false
    await connectProvider(
      { provider: copilotProvider, method: 'device', stdin: false },
      {
        ...baseDeps,
        copilot: async ({ signal, present }) => {
          await present({ code: 'ABCD-1234', expiresAt: 12_345 })
          invokeAddedSignalListeners('SIGINT', beforeSigint)
          observedAborted = signal.aborted
          return { accessToken: 'ghu_abc' }
        },
        enterCopilotDeviceCode: async (code, opts) => {
          assert.equal(code, 'ABCD-1234')
          assert.equal(opts.deadline, 12_345)
          return true
        },
      },
    )
    assert.equal(observedAborted, true)
    assert.deepEqual(stored, [
      {
        slot: 'githubCopilotToken',
        key: JSON.stringify({ accessToken: 'ghu_abc' }),
      },
    ])

    await assert.rejects(
      connectProvider(
        { provider: copilotProvider, method: 'device', stdin: false },
        {
          ...baseDeps,
          copilot: async ({ present }) => {
            await present({ code: 'FAIL-0000', expiresAt: 99 })
            return {}
          },
          enterCopilotDeviceCode: async () => false,
        },
      ),
      /GitHub device authorization did not complete\./,
    )

    stored.length = 0
    mockState.authorizeCopilot = async ({ present }) => {
      await present({ code: 'DEF-5678', expiresAt: 555 })
      return { token: 'from-hook' }
    }
    mockState.enterDeviceCodeInBrowser = async () => true
    await connectProvider(
      { provider: copilotProvider, method: 'device', stdin: false },
      baseDeps,
    )
    assert.deepEqual(stored, [
      {
        slot: 'githubCopilotToken',
        key: JSON.stringify({ token: 'from-hook' }),
      },
    ])
  })

  it('connects key-based and openai providers via connectProvider', async () => {
    const openai = LOGIN_PROVIDERS.find(p => p.id === 'openai')!
    const anthropic = LOGIN_PROVIDERS.find(p => p.id === 'anthropic')!
    const typesafe = LOGIN_PROVIDERS.find(p => p.id === 'typesafe')!

    const commands: Array<{
      cmd: string
      args: readonly string[]
      input?: string | undefined
    }> = []
    const stored: Array<{ slot: string; key: string }> = []
    const verified: string[] = []
    const deps = {
      readKey: async () => 'sk-test-key',
      command: async (
        cmd: string,
        args: readonly string[],
        options?: { input?: string | undefined },
      ) => {
        commands.push({ cmd, args, input: options?.input })
      },
      store: async (slot: string, key: string) => {
        stored.push({ slot, key })
      },
      verifyTypeSafe: async (key: string) => {
        verified.push(key)
      },
    }

    await connectProvider(
      { provider: openai, method: 'key', stdin: true },
      deps,
    )
    await connectProvider(
      { provider: openai, method: 'chatgpt-headless', stdin: false },
      deps,
    )
    await connectProvider(
      { provider: openai, method: 'chatgpt-browser', stdin: false },
      deps,
    )
    assert.deepEqual(commands, [
      { cmd: 'codex', args: ['login', '--with-api-key'], input: 'sk-test-key' },
      { cmd: 'codex', args: ['login', '--device-auth'], input: undefined },
      { cmd: 'codex', args: ['login'], input: undefined },
    ])

    await connectProvider(
      { provider: anthropic, method: 'key', stdin: false },
      deps,
    )
    await connectProvider(
      { provider: typesafe, method: 'key', stdin: false },
      deps,
    )
    assert.deepEqual(verified, ['sk-test-key'])

    let defaultVerifyKey = ''
    mockState.verifyTypeSafeProviderApiKey = async key => {
      defaultVerifyKey = key
    }
    await connectProvider(
      { provider: typesafe, method: 'key', stdin: false },
      { ...deps, verifyTypeSafe: undefined },
    )
    assert.equal(defaultVerifyKey, 'sk-test-key')

    const slotlessProvider: LoginProvider = {
      id: 'slotless',
      label: 'Slotless',
      methods: ['key'],
    }
    await assert.rejects(
      connectProvider(
        { provider: slotlessProvider, method: 'key', stdin: false },
        deps,
      ),
      /Provider has no API key storage slot\./,
    )
  })

  it('connects fireworks browser flow including SSH guard, TTY guard, and account selection', async () => {
    const fireworks = LOGIN_PROVIDERS.find(p => p.id === 'fireworks-ai')!
    const baseDeps = {
      readKey: async () => 'unused',
      command: async () => undefined,
      store: async () => undefined,
    }

    let sshActive = true
    mockState.getEnvValue = key =>
      sshActive && key === 'SSH_CONNECTION' ? '1.2.3.4 1 2 3' : undefined

    await assert.rejects(
      connectProvider(
        { provider: fireworks, method: 'browser', stdin: false },
        {
          ...baseDeps,
          fireworks: async ({ present }) => {
            await present(
              'https://fireworks.auth.us-west-2.amazoncognito.com/login',
            )
            return {}
          },
        },
      ),
      /Fireworks browser login requires a local Browse paired with Chrome/,
    )

    sshActive = false
    await withFakeStdin(false, async () => {
      await assert.rejects(
        connectProvider(
          { provider: fireworks, method: 'browser', stdin: false },
          {
            ...baseDeps,
            fireworks: async ({ chooseAccount }) => {
              await chooseAccount(['acct-1', 'acct-2'])
              return {}
            },
          },
        ),
        /Multiple Fireworks accounts found\. Retry browser login in an interactive terminal\./,
      )
    })

    const savedCreds: unknown[] = []
    const openedUrls: string[] = []
    mockState.withBrowserAuthNavigation = async (taskName, run, options) => {
      assert.equal(taskName, 'fireworks-login')
      assert.deepEqual(options.allowedOrigins, [
        'https://fireworks.auth.us-west-2.amazoncognito.com',
      ])
      return run(async url => {
        openedUrls.push(url)
      })
    }

    const beforeSigterm = new Set(
      process.listeners('SIGTERM') as Array<(...args: unknown[]) => void>,
    )
    await connectProvider(
      { provider: fireworks, method: 'browser', stdin: false },
      {
        ...baseDeps,
        choose: async (_label, accounts) => accounts[1]!,
        fireworks: async ({ signal, present, chooseAccount }) => {
          await present(
            'https://fireworks.auth.us-west-2.amazoncognito.com/login',
          )
          const picked = await chooseAccount(['acct-a', 'acct-b'])
          assert.equal(picked, 'acct-b')
          invokeAddedSignalListeners('SIGTERM', beforeSigterm)
          assert.equal(signal.aborted, true)
          return { apiKey: 'fw-secret', accountId: 'acct-b' }
        },
        saveFireworks: async cred => {
          savedCreds.push(cred)
        },
      },
    )
    assert.deepEqual(openedUrls, [
      'https://fireworks.auth.us-west-2.amazoncognito.com/login',
    ])
    assert.deepEqual(savedCreds, [{ apiKey: 'fw-secret', accountId: 'acct-b' }])
    assert.match(
      mockState.stdoutWrites.join(''),
      /Fireworks authorization opened in Browse\./,
    )

    let defaultSaved: unknown
    mockState.authorizeFireworks = async ({ chooseAccount }) => {
      const picked = await chooseAccount(['only-one', 'second'])
      return { picked }
    }
    mockState.saveFireworksCredential = async cred => {
      defaultSaved = cred
    }
    await withFakeStdin(true, async stdin => {
      const promise = connectProvider(
        { provider: fireworks, method: 'browser', stdin: false },
        baseDeps,
      )
      setTimeout(() => stdin.write('1\n'), 5)
      await promise
    })
    assert.deepEqual(defaultSaved, { picked: 'only-one' })
  })

  it('runs main for list, interactive TTY selection, credential storage, and error mapping', async () => {
    mockState.getScriptArgs = () => ['invalid', 'extra']
    await assert.rejects(
      main(),
      /Invalid login arguments\. Run ai-balancer:auth --help\./,
    )

    await withFakeStdin(false, async () => {
      mockState.getScriptArgs = () => []
      assert.equal(await main(), 0)
      const out = mockState.stdoutWrites.join('')
      for (const provider of LOGIN_PROVIDERS) {
        assert.ok(
          out.includes(`${provider.id}: ${provider.methods.join(', ')}`),
        )
      }
    })

    mockState.stdoutWrites.length = 0
    mockState.getScriptArgs = () => ['list']
    assert.equal(await main(), 0)
    assert.match(mockState.stdoutWrites.join(''), /github-copilot: device/)

    mockState.stdoutWrites.length = 0
    await withFakeStdin(true, async stdin => {
      mockState.getScriptArgs = () => []
      mockState.authorizeCopilot = async () => ({ token: 'tty-copilot' })
      mockState.writeManagedCatalogCredential = async () => undefined
      const promise = main()
      setTimeout(() => stdin.write('2\n'), 5)
      assert.equal(await promise, 0)
      assert.match(
        mockState.stdoutWrites.join(''),
        /GitHub Copilot login saved\./,
      )
    })

    mockState.stdoutWrites.length = 0
    await withFakeStdin(false, async stdin => {
      mockState.getScriptArgs = () => ['anthropic', '--stdin']
      const storedCalls: Array<{ id: string; key: string }> = []
      mockState.writeManagedCatalogCredential = async (id, key) => {
        storedCalls.push({ id, key })
      }
      const promise = main()
      stdin.write('sk-ant-123\n')
      stdin.end()
      assert.equal(await promise, 0)
      assert.deepEqual(storedCalls, [
        { id: 'anthropic-api-key', key: 'sk-ant-123' },
      ])
      assert.match(mockState.stdoutWrites.join(''), /Anthropic login saved\./)
    })

    await withFakeStdin(false, async stdin => {
      mockState.getScriptArgs = () => ['anthropic', '--stdin']
      mockState.writeManagedCatalogCredential = async () => {
        throw new Error('Credential binding missing')
      }
      const promise = main()
      stdin.write('sk-ant-bind\n')
      stdin.end()
      await assert.rejects(
        promise,
        /Credential setup is required\. Where: anthropic-api-key\./,
      )
    })

    await withFakeStdin(false, async stdin => {
      mockState.getScriptArgs = () => ['anthropic', '--stdin']
      mockState.writeManagedCatalogCredential = async () => {
        throw new Error('keychain locked')
      }
      const promise = main()
      stdin.write('sk-ant-lock\n')
      stdin.end()
      await assert.rejects(
        promise,
        /Could not save the credential\. Unlock or configure the OS credential store and retry\./,
      )
    })
  })

  it('executes CLI entrypoint when invoked as main module with list', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-login-cli-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const preloadPath = path.join(tmp, 'preload.mjs')
    const scriptOutputMockPath = path.join(tmp, 'script-output-mock.mjs')
    writeFileSync(
      scriptOutputMockPath,
      `import * as real from ${JSON.stringify(scriptUrl('process/script-output.mts'))}
const loggerProxy = {
  ...real.getScriptLogger(),
  write(chunk) {
    process.stdout.write(String(chunk))
    return true
  },
  stderr: {
    write(chunk) {
      process.stderr.write(String(chunk))
      return true
    },
  },
}
export function getScriptArgs() {
  return real.getScriptArgs()
}
export function getScriptLogger() {
  return loggerProxy
}
`,
    )
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL === ${JSON.stringify(TARGET_URL)} &&
      specifier === '../../../process/script-output.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(scriptOutputMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const result = spawnSync(
      process.execPath,
      ['--import', preloadPath, TARGET_PATH, 'list'],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout,
      /openai: chatgpt-browser, chatgpt-headless, key/,
    )
    assert.match(result.stdout, /opencode-go: key/)
  })
})
