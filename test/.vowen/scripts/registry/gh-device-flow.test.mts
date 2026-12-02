import assert from 'node:assert/strict'
import type { spawn as NodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'

interface LogEntry {
  level: 'fail' | 'info' | 'success' | 'warn'
  message: string
}

interface DebugEntry {
  args: unknown[]
  namespace: string
}

interface DeviceFlowMockState {
  browserApprovalCalls: Array<{
    code: string
    options: Record<string, unknown>
  }>
  browserApprovalHandler: (
    code: string,
    options: Record<string, unknown>,
  ) => Promise<string>
  debugCalls: DebugEntry[]
  logs: LogEntry[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => unknown
}

class FakeChildProcess extends EventEmitter {
  killSignals: NodeJS.Signals[] = []
  killThrows = false
  stderr: PassThrough | null = new PassThrough()
  stdin: PassThrough | null = new PassThrough()
  stdout: PassThrough | null = new PassThrough()

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killSignals.push(signal)
    if (this.killThrows) {
      throw new Error('kill failed')
    }
    return true
  }
}

const MOCK_KEY = Symbol.for('vowen.test.ghDeviceFlowMocks')
const mockState: DeviceFlowMockState = {
  browserApprovalCalls: [],
  browserApprovalHandler: async () => 'octocat',
  debugCalls: [],
  logs: [],
  spawnCalls: [],
  spawnHandler: () => new FakeChildProcess(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-device-flow-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceFlowMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args: [...args], options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:gh-device-flow-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceFlowMocks')]
          export function getDefaultLogger() {
            return {
              fail: message => state.logs.push({ level: 'fail', message }),
              info: message => state.logs.push({ level: 'info', message }),
              success: message => state.logs.push({ level: 'success', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-device-flow-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceFlowMocks')]
          export function debugNs(namespace, ...args) {
            state.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:gh-device-flow-code') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceFlowMocks')]
          export const DEVICE_LOGIN_URL = 'https://github.com/login/device?skip_account_picker=true'
          export async function enterDeviceCodeInBrowser(code, options = {}) {
            state.browserApprovalCalls.push({ code, options })
            return await state.browserApprovalHandler(code, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/gh-device-flow.mts')
    ) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:gh-device-flow-child-process',
        }
      }
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:gh-device-flow-logger' }
      }
      if (specifier === '../debug/output.mts') {
        return { shortCircuit: true, url: 'mock:gh-device-flow-debug' }
      }
      if (specifier === './gh-device-code.mts') {
        return { shortCircuit: true, url: 'mock:gh-device-flow-code' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  GH_LOGIN_ARGS,
  GH_LOGIN_SCOPES,
  noOpBrowserCommand,
  renderGhLoginCommand,
  reportSkippedBrowserStep,
  spawnGhDeviceFlowWith,
  spawnGhLogin,
  teeWatchingForDeviceCode,
} = await import('../../../../.vowen/scripts/registry/gh-device-flow.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.browserApprovalCalls.length = 0
  mockState.browserApprovalHandler = async () => 'octocat'
  mockState.debugCalls.length = 0
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => new FakeChildProcess()
}

function silenceStdStreams(t: test.TestContext): {
  stderr: string[]
  stdout: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderr.push(String(chunk))
    return true
  })
  return { stderr, stdout }
}

test('exports expected login args, scopes, and command helpers', () => {
  assert.deepEqual(GH_LOGIN_SCOPES, ['read:org', 'read:packages', 'workflow'])
  assert.deepEqual(GH_LOGIN_ARGS, [
    'auth',
    'login',
    '--hostname',
    'github.com',
    '--git-protocol',
    'ssh',
    '--scopes',
    'read:org,read:packages,workflow',
    '--web',
  ])
  assert.equal(
    renderGhLoginCommand(),
    'gh auth login --hostname github.com --git-protocol ssh --scopes read:org,read:packages,workflow --web',
  )
  assert.equal(
    noOpBrowserCommand('/path with spaces/node'),
    '"/path with spaces/node" -e ""',
  )
})

test('teeWatchingForDeviceCode handles null source, split codes, long chunks, and redundant sink', () => {
  resetMocks()
  const codes: string[] = []

  teeWatchingForDeviceCode(null, null, code => codes.push(code))
  teeWatchingForDeviceCode(undefined, null, code => codes.push(code))

  const source = new PassThrough()
  const sink = new PassThrough()
  const sinkChunks: string[] = []
  sink.on('data', chunk => sinkChunks.push(chunk.toString('utf8')))

  let redundant = false
  teeWatchingForDeviceCode(source, sink, code => codes.push(code), {
    isRedundant: () => redundant,
  })

  source.emit('data', 'First copy your one-time code: FC47')
  source.emit(
    'data',
    Buffer.from(
      '-DB80\nOpen this URL in your browser: https://github.com/login/device?extra=1234567890\n',
    ),
  )
  redundant = true
  source.emit('data', 'Authentication complete. ABCD-1234\n')

  assert.deepEqual(codes, ['FC47-DB80'])
  assert.equal(sinkChunks.length, 2)
  assert.ok(mockState.debugCalls.length >= 1)
  assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:gh-auth')
  assert.deepEqual(mockState.debugCalls[0]?.args, [
    'Authentication complete. ABCD-1234',
  ])

  const longChunkSource = new PassThrough()
  const longCodes: string[] = []
  teeWatchingForDeviceCode(longChunkSource, null, code => longCodes.push(code))
  longChunkSource.emit(
    'data',
    `First copy your one-time code: AB12-CD34 and then ${'x'.repeat(80)}\n`,
  )
  assert.deepEqual(longCodes, ['AB12-CD34'])
  assert.equal(mockState.debugCalls.length, 2)
})

test('reportSkippedBrowserStep warns appropriately when code was not seen', () => {
  resetMocks()

  reportSkippedBrowserStep({ sawCode: true, wired: true })
  assert.equal(mockState.logs.length, 0)

  reportSkippedBrowserStep({ sawCode: false, wired: true })
  reportSkippedBrowserStep({ sawCode: false, wired: false })

  assert.equal(mockState.logs.length, 2)
  assert.match(
    mockState.logs[0]!.message,
    /exited without printing a device code/u,
  )
  assert.match(mockState.logs[1]!.message, /the browser step never started/u)
})

test('spawnGhDeviceFlowWith returns 1 on pre-aborted signal or invalid timeout', async () => {
  resetMocks()
  let spawned = false
  const fakeSpawn = (() => {
    spawned = true
    return new FakeChildProcess()
  }) as unknown as typeof NodeSpawn

  const ac = new AbortController()
  ac.abort()
  assert.equal(await spawnGhDeviceFlowWith(fakeSpawn, { signal: ac.signal }), 1)
  assert.equal(await spawnGhDeviceFlowWith(fakeSpawn, { timeoutMs: 0 }), 1)
  assert.equal(await spawnGhDeviceFlowWith(fakeSpawn, { timeoutMs: -5 }), 1)
  assert.equal(
    await spawnGhDeviceFlowWith(fakeSpawn, { timeoutMs: Number.NaN }),
    1,
  )
  assert.equal(await spawnGhDeviceFlowWith(fakeSpawn, { timeoutMs: 1.5 }), 1)
  assert.equal(spawned, false)
})

test('spawnGhDeviceFlowWith handles Date.now jump before deadline check', async t => {
  resetMocks()
  let nowCall = 0
  t.mock.method(Date, 'now', () => {
    nowCall += 1
    return nowCall === 1 ? 1000 : 5000
  })

  let spawned = false
  const fakeSpawn = (() => {
    spawned = true
    return new FakeChildProcess()
  }) as unknown as typeof NodeSpawn

  assert.equal(await spawnGhDeviceFlowWith(fakeSpawn, { timeoutMs: 100 }), 1)
  assert.equal(spawned, false)
})

test('spawnGhDeviceFlowWith handles spawn throw and missing streams', async t => {
  resetMocks()
  silenceStdStreams(t)

  const throwingSpawn = (() => {
    throw new Error('enoent')
  }) as unknown as typeof NodeSpawn
  assert.equal(await spawnGhDeviceFlowWith(throwingSpawn), 1)
  assert.match(
    mockState.logs[0]!.message,
    /could not start device authorization \(enoent\)/u,
  )

  mockState.logs.length = 0
  const noStreamChild = new FakeChildProcess()
  noStreamChild.stdout = null
  noStreamChild.stderr = null
  const noStreamSpawn = (() => noStreamChild) as unknown as typeof NodeSpawn

  assert.equal(await spawnGhDeviceFlowWith(noStreamSpawn), 1)
  assert.deepEqual(noStreamChild.killSignals, ['SIGKILL'])
  assert.match(mockState.logs[0]!.message, /no readable streams/u)
})

test('spawnGhDeviceFlowWith runs full device code approval and suppresses redundant stdout afterward', async t => {
  resetMocks()
  const captured = silenceStdStreams(t)

  const child = new FakeChildProcess()
  const stdinChunks: string[] = []
  child.stdin?.on('data', chunk => stdinChunks.push(chunk.toString('utf8')))

  let spawnCommand = ''
  let spawnArgs: readonly string[] = []
  let spawnEnv: NodeJS.ProcessEnv | undefined
  const fakeSpawn = ((
    command: string,
    args: readonly string[],
    options: { env?: NodeJS.ProcessEnv },
  ) => {
    spawnCommand = command
    spawnArgs = args
    spawnEnv = options.env
    return child
  }) as unknown as typeof NodeSpawn

  let resolveApproval: ((user: string) => void) | undefined
  mockState.browserApprovalHandler = async () =>
    await new Promise<string>(resolve => {
      resolveApproval = resolve
    })

  const flowPromise = spawnGhDeviceFlowWith(fakeSpawn, {
    expectedLogin: 'octocat',
    timeoutMs: 200,
  })

  child.stdout?.emit('data', 'First copy your one-time code: FC47-DB80\n')
  child.stderr?.emit('data', 'Duplicate code FC47-DB80 on stderr\n')

  assert.equal(mockState.browserApprovalCalls.length, 1)
  assert.equal(mockState.browserApprovalCalls[0]?.code, 'FC47-DB80')
  assert.equal(captured.stdout.length, 1)
  assert.equal(captured.stderr.length, 1)

  resolveApproval?.('octocat')
  await new Promise(resolve => setTimeout(resolve, 10))

  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(mockState.logs[0]!.message, /completed as octocat/u)

  child.stdout?.emit('data', 'Post-approval noisy line\n')
  assert.ok(!captured.stdout.join('').includes('Post-approval noisy line'))
  assert.ok(mockState.debugCalls.length >= 1)

  child.emit('close', null)
  const exitCode = await flowPromise

  assert.equal(exitCode, 0)
  assert.equal(spawnCommand, 'gh')
  assert.deepEqual(spawnArgs, GH_LOGIN_ARGS)
  assert.equal(spawnEnv?.['BROWSER'], noOpBrowserCommand(process.execPath))
  assert.equal(spawnEnv?.['GH_BROWSER'], noOpBrowserCommand(process.execPath))
  assert.equal(stdinChunks.join(''), '\n')
})

test('spawnGhDeviceFlowWith reports manual fallback on unconfirmed or failing browser approval and ignores late completion', async t => {
  resetMocks()
  silenceStdStreams(t)

  const child1 = new FakeChildProcess()
  mockState.browserApprovalHandler = async () => ''
  const p1 = spawnGhDeviceFlowWith(
    (() => child1) as unknown as typeof NodeSpawn,
  )
  child1.stdout?.emit('data', 'Code: 1111-2222\n')
  await new Promise(resolve => setTimeout(resolve, 10))
  child1.emit('close', 0)
  assert.equal(await p1, 0)
  assert.match(
    mockState.logs[0]!.message,
    /Browser approval was not confirmed/u,
  )

  mockState.logs.length = 0
  const child2 = new FakeChildProcess()
  mockState.browserApprovalHandler = async () => {
    throw new Error('browser crashed')
  }
  const p2 = spawnGhDeviceFlowWith(
    (() => child2) as unknown as typeof NodeSpawn,
  )
  child2.stdout?.emit('data', 'Code: 3333-4444\n')
  await new Promise(resolve => setTimeout(resolve, 10))
  child2.emit('close', 2)
  assert.equal(await p2, 2)
  assert.match(
    mockState.logs[0]!.message,
    /Browser approval failed \(browser crashed\)/u,
  )

  mockState.logs.length = 0
  const child3 = new FakeChildProcess()
  let resolveLate: ((user: string) => void) | undefined
  let rejectLate: ((error: Error) => void) | undefined
  mockState.browserApprovalHandler = async () =>
    await new Promise<string>(resolve => {
      resolveLate = resolve
    })
  const p3 = spawnGhDeviceFlowWith(
    (() => child3) as unknown as typeof NodeSpawn,
  )
  child3.stdout?.emit('data', 'Code: 5555-6666\n')
  child3.emit('close', 0)
  assert.equal(await p3, 0)
  resolveLate?.('octocat')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mockState.logs.length, 0)

  const child4 = new FakeChildProcess()
  mockState.browserApprovalHandler = async () =>
    await new Promise<string>((_resolve, reject) => {
      rejectLate = reject
    })
  const p4 = spawnGhDeviceFlowWith(
    (() => child4) as unknown as typeof NodeSpawn,
  )
  child4.stdout?.emit('data', 'Code: 7777-8888\n')
  child4.emit('close', 0)
  assert.equal(await p4, 0)
  rejectLate?.(new Error('late err'))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mockState.logs.length, 0)
})

test('spawnGhDeviceFlowWith handles child error events, timeout, abort signal, kill failure, and duplicate finish/stop', async t => {
  resetMocks()
  silenceStdStreams(t)

  const errChild1 = new FakeChildProcess()
  const pErr1 = spawnGhDeviceFlowWith(
    (() => errChild1) as unknown as typeof NodeSpawn,
  )
  errChild1.emit('error', Object.assign(new Error('failed'), { code: 3 }))
  errChild1.emit('close', 0)
  assert.equal(await pErr1, 3)

  mockState.logs.length = 0
  const errChild2 = new FakeChildProcess()
  const pErr2 = spawnGhDeviceFlowWith(
    (() => errChild2) as unknown as typeof NodeSpawn,
  )
  errChild2.emit(
    'error',
    Object.assign(new Error('enoent'), { code: 'ENOENT' }),
  )
  assert.equal(await pErr2, 1)

  mockState.logs.length = 0
  const timeoutChild = new FakeChildProcess()
  timeoutChild.killThrows = true
  const pTimeout = spawnGhDeviceFlowWith(
    (() => timeoutChild) as unknown as typeof NodeSpawn,
    { timeoutMs: 20 },
  )
  assert.equal(await pTimeout, 1)
  assert.match(
    mockState.logs[0]!.message,
    /device authorization timed out; child termination failed \(kill failed\)/u,
  )

  mockState.logs.length = 0
  const abortChild = new FakeChildProcess()
  const ac = new AbortController()
  const pAbort = spawnGhDeviceFlowWith(
    (() => abortChild) as unknown as typeof NodeSpawn,
    { signal: ac.signal },
  )
  ac.abort()
  abortChild.emit('error', new Error('after abort'))
  abortChild.emit('close', 0)
  assert.equal(await pAbort, 1)
  assert.match(
    mockState.logs[0]!.message,
    /device authorization was cancelled/u,
  )
})

test('spawnGhDeviceFlowWith ignores code emitted after flow finishes and deduplicates stop during kill', async t => {
  resetMocks()
  silenceStdStreams(t)

  const child = new FakeChildProcess()
  const ac = new AbortController()
  const originalKill = child.kill.bind(child)
  child.kill = signal => {
    originalKill(signal)
    ac.abort()
    child.emit('close', 1)
    return true
  }

  const p = spawnGhDeviceFlowWith(
    (() => child) as unknown as typeof NodeSpawn,
    { args: ['auth', 'status'], signal: ac.signal },
  )
  ac.abort()
  child.stdout?.emit('data', 'Late code: ABCD-EF12\n')
  assert.equal(await p, 1)
  assert.equal(mockState.browserApprovalCalls.length, 0)
})

test('spawnGhLogin delegates to spawnGhDeviceFlowWith using node:child_process spawn', async t => {
  resetMocks()
  silenceStdStreams(t)

  const child = new FakeChildProcess()
  mockState.spawnHandler = () => {
    queueMicrotask(() => {
      child.stdout?.emit('data', 'First copy your one-time code: A1B2-C3D4\n')
      child.emit('close', 0)
    })
    return child
  }

  const code = await spawnGhLogin({
    expectedLogin: 'octocat',
    repository: 'vowen/core',
  })
  assert.equal(code, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
})
