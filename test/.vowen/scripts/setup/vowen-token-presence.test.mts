import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  ChildPromise,
  ChildResult,
} from '../../../../.vowen/scripts/process/child-process.mts'
import type { VowenCredentialSpawn } from '../../../../.vowen/scripts/setup/vowen-token-presence.mts'

interface TokenPresenceMockState {
  probeEnvCalls: Array<Record<string, string | undefined> | undefined>
  probeError: Error | undefined
  probeResult: { source: 'env' | undefined; token: string | undefined }
  resolveCalls: Array<{ allowOnePassword?: boolean }>
  resolveError: Error | undefined
  resolveResult: { source?: string; token?: string }
}

const MOCK_KEY = Symbol.for('vowen.test.vowenTokenPresenceMocks')
const mockState: TokenPresenceMockState = {
  probeEnvCalls: [],
  probeError: undefined,
  probeResult: { source: undefined, token: undefined },
  resolveCalls: [],
  resolveError: undefined,
  resolveResult: { token: undefined },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:token-presence-probe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenTokenPresenceMocks')]
          export async function probeApiTokenResolution(env) {
            state.probeEnvCalls.push(env)
            if (state.probeError) throw state.probeError
            return state.probeResult
          }
        `,
      }
    }
    if (url === 'mock:token-presence-resolve') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenTokenPresenceMocks')]
          export async function resolveVowenApiToken(opts) {
            state.resolveCalls.push(opts)
            if (state.resolveError) throw state.resolveError
            return state.resolveResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/vowen-token-presence.mts',
      )
    ) {
      if (specifier === './security/lib/api-token.mts') {
        return { shortCircuit: true, url: 'mock:token-presence-probe' }
      }
      if (specifier === '../auth/socket/token.mts') {
        return { shortCircuit: true, url: 'mock:token-presence-resolve' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  launchVowenCommandWithoutRequiredCredential,
  launchVowenCredentialCommand,
  socketCredentialExecMain,
  socketTokenPresenceMain,
  socketTokenPresenceStatus,
} = await import('../../../../.vowen/scripts/setup/vowen-token-presence.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.probeEnvCalls.length = 0
  mockState.probeError = undefined
  mockState.probeResult = { source: undefined, token: undefined }
  mockState.resolveCalls.length = 0
  mockState.resolveError = undefined
  mockState.resolveResult = { token: undefined }
}

function createFakeChild(result: {
  code: number | null
  signal: NodeJS.Signals | null
}): {
  child: ChildPromise
  killed: NodeJS.Signals[]
  resolveNow: () => void
} {
  const killed: NodeJS.Signals[] = []
  let resolvePromise!: (value: ChildResult) => void
  const promise = new Promise<ChildResult>(resolve => {
    resolvePromise = resolve
  }) as ChildPromise
  const fakeProcess = {
    kill(signal: NodeJS.Signals) {
      killed.push(signal)
      return true
    },
  } as unknown as ChildResult['process']
  Object.defineProperty(promise, 'process', { value: fakeProcess })
  return {
    child: promise,
    killed,
    resolveNow() {
      resolvePromise({
        code: result.code,
        process: fakeProcess,
        signal: result.signal,
        stderr: '',
        stdout: '',
      })
    },
  }
}

test('socketTokenPresenceStatus maps probe results and errors to 0, 3, and 2', async () => {
  resetMocks()
  assert.equal(
    await socketTokenPresenceStatus({
      probe: async () => ({ source: 'env', token: 'vowen-token-abc' }),
    }),
    0,
  )
  assert.equal(
    await socketTokenPresenceStatus({
      probe: async () => ({ source: undefined, token: undefined }),
    }),
    3,
  )
  assert.equal(
    await socketTokenPresenceStatus({
      probe: async () => {
        throw new Error('probe boom')
      },
    }),
    2,
  )

  mockState.probeResult = { source: 'env', token: 'default-probe-token' }
  assert.equal(await socketTokenPresenceStatus(), 0)
})

test('launchVowenCredentialCommand handles missing token, resolve errors, empty command, and signal forwarding', async () => {
  resetMocks()

  const missingToken = await launchVowenCredentialCommand('echo', ['hi'], {
    resolve: async () => ({ token: undefined }),
  })
  assert.deepEqual(missingToken, { code: 2, signal: null })

  const rejected = await launchVowenCredentialCommand('echo', ['hi'], {
    resolve: async () => {
      throw new Error('resolve failed')
    },
  })
  assert.deepEqual(rejected, { code: 2, signal: null })

  const emptyCmd = await launchVowenCredentialCommand('', [], {
    resolve: async () => ({ source: 'managed-keychain', token: 'tok-valid' }),
  })
  assert.deepEqual(emptyCmd, { code: 2, signal: null })

  const spawned: Array<{
    args: string[]
    command: string
    env: NodeJS.ProcessEnv
  }> = []
  const fake = createFakeChild({ code: 0, signal: null })
  const spawnMock: VowenCredentialSpawn = (command, args, opts) => {
    spawned.push({ args, command, env: opts.env })
    return fake.child
  }

  const pending = launchVowenCredentialCommand('my-cmd', ['--flag'], {
    env: { EXISTING_VAR: '1' },
    resolve: async () => ({ source: 'managed-keychain', token: 'tok-secret' }),
    spawn: spawnMock,
  })

  await new Promise(resolve => setTimeout(resolve, 0))
  ;(process as NodeJS.EventEmitter).emit('SIGINT')
  ;(process as NodeJS.EventEmitter).emit('SIGTERM')
  ;(process as NodeJS.EventEmitter).emit('SIGHUP')
  fake.resolveNow()

  const outcome = await pending
  assert.deepEqual(outcome, { code: 0, signal: null })
  assert.deepEqual(fake.killed, ['SIGINT', 'SIGTERM', 'SIGHUP'])
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0]?.command, 'my-cmd')
  assert.deepEqual(spawned[0]?.args, ['--flag'])
  assert.equal(spawned[0]?.env.EXISTING_VAR, '1')
  assert.equal(spawned[0]?.env.SOCKET_API_TOKEN, 'tok-secret')
  assert.equal(spawned[0]?.env.SOCKET_API_KEY, 'tok-secret')
})

test('launchVowenCommandWithoutRequiredCredential handles empty command, probe token/absent/error, and spawn failure', async () => {
  resetMocks()

  assert.deepEqual(await launchVowenCommandWithoutRequiredCredential('', []), {
    code: 2,
    signal: null,
  })

  const envWithToken: NodeJS.ProcessEnv[] = []
  const fakePresent = createFakeChild({ code: 0, signal: null })
  fakePresent.resolveNow()
  const resPresent = await launchVowenCommandWithoutRequiredCredential(
    'tool',
    ['arg1'],
    {
      env: { BASE: 'yes' },
      probe: async () => ({ source: 'env', token: 'tok-optional' }),
      spawn: (_cmd, _args, opts) => {
        envWithToken.push(opts.env)
        return fakePresent.child
      },
    },
  )
  assert.deepEqual(resPresent, { code: 0, signal: null })
  assert.equal(envWithToken[0]?.SOCKET_API_TOKEN, 'tok-optional')
  assert.equal(envWithToken[0]?.SOCKET_API_KEY, 'tok-optional')

  const envWithoutToken: NodeJS.ProcessEnv[] = []
  const fakeMissing = createFakeChild({ code: 4, signal: null })
  fakeMissing.resolveNow()
  const resMissing = await launchVowenCommandWithoutRequiredCredential(
    'tool',
    [],
    {
      env: { SOCKET_API_TOKEN: 'stale', SOCKET_API_KEY: 'stale' },
      probe: async () => {
        throw new Error('probe fail')
      },
      spawn: (_cmd, _args, opts) => {
        envWithoutToken.push(opts.env)
        return fakeMissing.child
      },
    },
  )
  assert.deepEqual(resMissing, { code: 4, signal: null })
  assert.equal(envWithoutToken[0]?.SOCKET_API_TOKEN, undefined)
  assert.equal(envWithoutToken[0]?.SOCKET_API_KEY, undefined)

  const envInvalidToken: NodeJS.ProcessEnv[] = []
  const fakeInvalid = createFakeChild({ code: 0, signal: null })
  fakeInvalid.resolveNow()
  await launchVowenCommandWithoutRequiredCredential('tool', [], {
    probe: async () => ({
      source: undefined,
      token: 'invalid token with spaces',
    }),
    spawn: (_cmd, _args, opts) => {
      envInvalidToken.push(opts.env)
      return fakeInvalid.child
    },
  })
  assert.equal(envInvalidToken[0]?.SOCKET_API_TOKEN, undefined)
  assert.equal(envInvalidToken[0]?.SOCKET_API_KEY, undefined)

  const spawnThrows = await launchVowenCommandWithoutRequiredCredential(
    'tool',
    [],
    {
      probe: async () => ({ source: undefined, token: undefined }),
      spawn: () => {
        throw new Error('spawn sync throw')
      },
    },
  )
  assert.deepEqual(spawnThrows, { code: 2, signal: null })
})

test('socketTokenPresenceMain writes JSON only when --json is present', async t => {
  resetMocks()
  const origArgv = [...process.argv]
  const stdoutChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  try {
    mockState.probeResult = { source: 'env', token: 'tok-present' }
    process.argv = ['node', 'script.mts']
    assert.equal(await socketTokenPresenceMain(), 0)
    assert.deepEqual(stdoutChunks, [])

    process.argv = ['node', 'script.mts', '--json']
    assert.equal(await socketTokenPresenceMain(), 0)
    assert.deepEqual(stdoutChunks, ['{"exitCode":0,"present":true}\n'])

    stdoutChunks.length = 0
    mockState.probeResult = { source: undefined, token: undefined }
    assert.equal(await socketTokenPresenceMain(), 3)
    assert.deepEqual(stdoutChunks, ['{"exitCode":3,"present":false}\n'])
  } finally {
    process.argv = origArgv
  }
})

test('socketCredentialExecMain dispatches --exec and --exec-optional and propagates exitCode or signal', async t => {
  resetMocks()
  const origArgv = [...process.argv]
  const origExitCode = process.exitCode
  const killCalls: Array<{ pid: number; signal?: string | number }> = []
  t.mock.method(process, 'kill', (pid: number, signal?: string | number) => {
    killCalls.push({ pid, signal })
    return true
  })

  try {
    mockState.resolveResult = { source: 'managed-keychain', token: 'tok-exec' }
    process.argv = [
      'node',
      'script.mts',
      '--exec',
      process.execPath,
      '-e',
      'process.exit(process.env.SOCKET_API_TOKEN === "tok-exec" ? 0 : 7)',
    ]
    await socketCredentialExecMain()
    assert.equal(process.exitCode, 0)

    mockState.probeResult = { source: undefined, token: undefined }
    process.argv = [
      'node',
      'script.mts',
      '--exec-optional',
      process.execPath,
      '-e',
      'process.exit(5)',
    ]
    await socketCredentialExecMain()
    assert.equal(process.exitCode, 5)

    process.argv = [
      'node',
      'script.mts',
      '--exec-optional',
      process.execPath,
      '-e',
      'process.kill(process.pid, "SIGTERM")',
    ]
    await socketCredentialExecMain()
    assert.deepEqual(killCalls, [{ pid: process.pid, signal: 'SIGTERM' }])

    process.argv = ['node', 'script.mts', '--exec']
    await socketCredentialExecMain()
    assert.equal(process.exitCode, 2)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})

test('CLI entrypoint handles status, --json, --describe, --exec, and --exec-optional', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const probeMockPath = path.join(dir, 'probe.mjs')
  const resolveMockPath = path.join(dir, 'resolve.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/vowen-token-presence.mts',
  )

  writeFileSync(
    probeMockPath,
    `export async function probeApiTokenResolution() {
  const tok = process.env.VOWEN_TEST_PROBE_TOKEN
  return tok ? { token: tok, source: 'env' } : { token: undefined, source: undefined }
}
`,
  )
  writeFileSync(
    resolveMockPath,
    `export async function resolveVowenApiToken() {
  const tok = process.env.VOWEN_TEST_RESOLVE_TOKEN
  return tok ? { token: tok, source: 'managed-keychain' } : { token: undefined }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/vowen-token-presence.mts')) {
      if (specifier === './security/lib/api-token.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(probeMockPath).href)} }
      }
      if (specifier === '../auth/socket/token.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(resolveMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--describe'],
    { encoding: 'utf8', env: { ...process.env } },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)

  const absentJsonRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_PROBE_TOKEN: '' },
    },
  )
  assert.equal(absentJsonRun.status, 3, absentJsonRun.stderr)
  assert.equal(absentJsonRun.stdout.trim(), '{"exitCode":3,"present":false}')

  const execRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      scriptPath,
      '--exec',
      process.execPath,
      '-e',
      'process.exit(process.env.SOCKET_API_KEY === "cli-tok" ? 0 : 8)',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_RESOLVE_TOKEN: 'cli-tok' },
    },
  )
  assert.equal(execRun.status, 0, execRun.stderr)

  const execOptionalRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      scriptPath,
      '--exec-optional',
      process.execPath,
      '-e',
      'process.exit(0)',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_PROBE_TOKEN: '' },
    },
  )
  assert.equal(execOptionalRun.status, 0, execOptionalRun.stderr)
})
