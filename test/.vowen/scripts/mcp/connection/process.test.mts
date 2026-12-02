import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockProcessEntry {
  command: string
  pid: number
  ppid: number
  startedAt: string
}

interface MockChildProcess {
  pid: number | undefined
  stdin: { end: () => void } | null
  stdout: EventEmitter | null
  stderr: EventEmitter | null
  kill: (signal: NodeJS.Signals) => boolean
}

interface MockChildTask extends Promise<{
  code: number | undefined
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  process: MockChildProcess
}> {
  process: MockChildProcess
}

interface McpProcessMockState {
  platform: string
  win32: boolean
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockChildTask
  readProcessTable: () => MockProcessEntry[]
  collectWithDescendants: (
    entries: readonly MockProcessEntry[],
    roots: ReadonlySet<number>,
  ) => Set<number>
  killProcesses: (entries: readonly MockProcessEntry[]) => Promise<number[]>
  readProcessTableCalls: number
  collectCalls: Array<{
    entries: readonly MockProcessEntry[]
    roots: ReadonlySet<number>
  }>
  killProcessesCalls: Array<readonly MockProcessEntry[]>
}

const MOCK_KEY = Symbol.for('vowen.test.mcpProcessMocks')
const TEST_CWD = path.join(os.tmpdir(), 'vowen-mcp-process-test')

function createImmediateTask(
  overrides: {
    code?: number | undefined
    signal?: NodeJS.Signals | null
    stdout?: string
    stderr?: string
    pid?: number | undefined
    hasStdin?: boolean
    hasStdout?: boolean
    hasStderr?: boolean
  } = {},
): MockChildTask {
  const childProcess: MockChildProcess = {
    pid: 'pid' in overrides ? overrides.pid : 1234,
    stdin: overrides.hasStdin === false ? null : { end: () => {} },
    stdout: overrides.hasStdout === false ? null : new EventEmitter(),
    stderr: overrides.hasStderr === false ? null : new EventEmitter(),
    kill: () => true,
  }
  const promise = Promise.resolve({
    code: 'code' in overrides ? overrides.code : 0,
    signal: overrides.signal ?? null,
    stdout: overrides.stdout ?? '',
    stderr: overrides.stderr ?? '',
    process: childProcess,
  })
  return Object.assign(promise, { process: childProcess })
}

function createDeferredTask(
  overrides: {
    pid?: number | undefined
    hasStdin?: boolean
    hasStdout?: boolean
    hasStderr?: boolean
    killImpl?: (signal: NodeJS.Signals) => boolean
  } = {},
): {
  task: MockChildTask
  stdinEnds: () => number
  signals: NodeJS.Signals[]
  resolve: (value: {
    code: number | undefined
    signal?: NodeJS.Signals | null
    stdout?: string
    stderr?: string
  }) => void
  reject: (error: unknown) => void
} {
  let stdinEndCount = 0
  const signals: NodeJS.Signals[] = []
  const childProcess: MockChildProcess = {
    pid: 'pid' in overrides ? overrides.pid : 4321,
    stdin:
      overrides.hasStdin === false
        ? null
        : {
            end: () => {
              stdinEndCount += 1
            },
          },
    stdout: overrides.hasStdout === false ? null : new EventEmitter(),
    stderr: overrides.hasStderr === false ? null : new EventEmitter(),
    kill: signal => {
      signals.push(signal)
      return overrides.killImpl ? overrides.killImpl(signal) : true
    },
  }
  let resolveFn!: (value: {
    code: number | undefined
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
    process: MockChildProcess
  }) => void
  let rejectFn!: (error: unknown) => void
  const promise = new Promise<{
    code: number | undefined
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
    process: MockChildProcess
  }>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  const task = Object.assign(promise, { process: childProcess })
  return {
    task,
    stdinEnds: () => stdinEndCount,
    signals,
    resolve: value =>
      resolveFn({
        code: value.code,
        signal: value.signal ?? null,
        stdout: value.stdout ?? '',
        stderr: value.stderr ?? '',
        process: childProcess,
      }),
    reject: error => rejectFn(error),
  }
}

const mockState: McpProcessMockState = {
  platform: 'darwin',
  win32: false,
  spawnCalls: [],
  spawnHandler: () => createImmediateTask(),
  readProcessTable: () => [],
  collectWithDescendants: (_entries, roots) => new Set(roots),
  killProcesses: async () => [],
  readProcessTableCalls: 0,
  collectCalls: [],
  killProcessesCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-node-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpProcessMocks')]
          export default {
            get platform() { return state.platform },
          }
        `,
      }
    }
    if (url === 'mock:mcp-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpProcessMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    if (url === 'mock:mcp-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpProcessMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:mcp-reset-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpProcessMocks')]
          export function readProcessTable() {
            state.readProcessTableCalls += 1
            return state.readProcessTable()
          }
          export function collectWithDescendants(entries, roots) {
            state.collectCalls.push({ entries, roots })
            return state.collectWithDescendants(entries, roots)
          }
          export function killProcesses(entries) {
            state.killProcessesCalls.push(entries)
            return state.killProcesses(entries)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/connection/process.mts')
    ) {
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:mcp-node-process' }
      }
      if (specifier === '../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:mcp-platform' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:mcp-child-process' }
      }
      if (specifier === '../reset-process.mts') {
        return { shortCircuit: true, url: 'mock:mcp-reset-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MCP_OUTPUT_LIMIT, findMcpAuthorizationUrl, runMcpCommand } =
  await import('../../../../../.vowen/scripts/mcp/connection/process.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.platform = 'darwin'
  mockState.win32 = false
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => createImmediateTask()
  mockState.readProcessTable = () => []
  mockState.collectWithDescendants = (_entries, roots) => new Set(roots)
  mockState.killProcesses = async () => []
  mockState.readProcessTableCalls = 0
  mockState.collectCalls.length = 0
  mockState.killProcessesCalls.length = 0
}

test('MCP_OUTPUT_LIMIT equals 64 KiB', () => {
  assert.equal(MCP_OUTPUT_LIMIT, 64 * 1024)
})

test('findMcpAuthorizationUrl filters invalid, untrusted, non-oauth, and sensitive URLs', () => {
  const hosts = ['auth.example.com']

  assert.equal(findMcpAuthorizationUrl('no urls here', hosts), undefined)
  assert.equal(
    findMcpAuthorizationUrl(
      [
        'https://[invalid-url',
        'https://evil.example.com/authorize?state=1',
        'https://auth.example.com:8443/authorize?state=1',
        'https://user@auth.example.com/authorize?state=1',
        'https://:pass@auth.example.com/authorize?state=1',
        'https://auth.example.com/authorize#fragment',
        'https://auth.example.com/login',
        'https://auth.example.com/oauth2/authorize?access_token=secret',
        'https://auth.example.com/oauth2/authorize?client_secret=secret',
        'https://auth.example.com/oauth2/authorize?id_token=secret',
        'https://auth.example.com/oauth2/authorize?password=secret',
        'https://auth.example.com/oauth2/authorize?code=secret',
        'https://auth.example.com/oauth2/authorize?refresh_token=secret',
      ].join('\n'),
      hosts,
    ),
    undefined,
  )

  assert.equal(
    findMcpAuthorizationUrl(
      'Open https://auth.example.com/oauth2/authorize?client_id=abc&state=xyz to continue',
      hosts,
    ),
    'https://auth.example.com/oauth2/authorize?client_id=abc&state=xyz',
  )
  assert.equal(
    findMcpAuthorizationUrl('Visit https://auth.example.com/oauth', hosts),
    'https://auth.example.com/oauth',
  )
})

test('runMcpCommand handles pre-aborted signals, invalid timeouts, and spawn errors', async () => {
  resetMocks()
  const controller = new AbortController()
  controller.abort()

  const abortedResult = await runMcpCommand(
    { command: 'mcp-cli', args: ['status'] },
    { cwd: TEST_CWD, timeoutMs: 1000, signal: controller.signal },
  )
  assert.deepEqual(abortedResult, { outcome: 'cancelled', stdout: '' })
  assert.equal(mockState.spawnCalls.length, 0)

  for (const timeoutMs of [0, -10, 1.5, Number.NaN]) {
    const invalidResult = await runMcpCommand(
      { command: 'mcp-cli', args: [] },
      { cwd: TEST_CWD, timeoutMs },
    )
    assert.deepEqual(invalidResult, { outcome: 'failed', stdout: '' })
  }

  mockState.spawnHandler = () => {
    const error = new Error('not found') as NodeJS.ErrnoException
    error.code = 'ENOENT'
    throw error
  }
  assert.deepEqual(
    await runMcpCommand(
      { command: 'mcp-cli', args: [] },
      { cwd: TEST_CWD, timeoutMs: 1000 },
    ),
    { outcome: 'unavailable', stdout: '' },
  )

  mockState.spawnHandler = () => {
    const error = new Error('permission denied') as NodeJS.ErrnoException
    error.code = 'EACCES'
    throw error
  }
  assert.deepEqual(
    await runMcpCommand(
      { command: 'mcp-cli', args: [] },
      { cwd: TEST_CWD, timeoutMs: 1000 },
    ),
    { outcome: 'failed', stdout: '' },
  )

  mockState.spawnHandler = () => {
    // eslint-disable-next-line no-throw-literal
    throw 'non-object-error'
  }
  assert.deepEqual(
    await runMcpCommand(
      { command: 'mcp-cli', args: [] },
      { cwd: TEST_CWD, timeoutMs: 1000 },
    ),
    { outcome: 'failed', stdout: '' },
  )
})

test('runMcpCommand completes normally and respects keepStdinOpen and terminal wrapping', async () => {
  resetMocks()
  const deferred = createDeferredTask()
  mockState.spawnHandler = () => deferred.task

  const pending = runMcpCommand(
    { command: 'mcp-cli', args: ['auth', 'login'] },
    { cwd: TEST_CWD, timeoutMs: 500 },
  )
  assert.equal(deferred.stdinEnds(), 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'mcp-cli',
    args: ['auth', 'login'],
    options: {
      cwd: TEST_CWD,
      stdio: 'pipe',
      throws: false,
      timeout: 2500,
    },
  })
  deferred.resolve({ code: 0, stdout: 'logged in' })
  assert.deepEqual(await pending, {
    outcome: 'completed',
    code: 0,
    stdout: 'logged in',
  })

  // keepStdinOpen: true keeps stdin open
  resetMocks()
  const openStdinTask = createDeferredTask()
  mockState.spawnHandler = () => openStdinTask.task
  const openPending = runMcpCommand(
    { command: 'mcp-cli', args: [] },
    { cwd: TEST_CWD, timeoutMs: 500, keepStdinOpen: true },
  )
  assert.equal(openStdinTask.stdinEnds(), 0)
  openStdinTask.resolve({ code: 0, stdout: 'ok' })
  await openPending

  // terminal: true on win32 does not wrap with script
  resetMocks()
  mockState.win32 = true
  mockState.spawnHandler = () =>
    createImmediateTask({
      hasStdin: false,
      hasStdout: false,
      hasStderr: false,
      stdout: 'win-ok',
    })
  const winResult = await runMcpCommand(
    { command: 'mcp-cli', args: ['--flag'] },
    { cwd: TEST_CWD, timeoutMs: 500, terminal: true },
  )
  assert.equal(winResult.stdout, 'win-ok')
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'mcp-cli',
    args: ['--flag'],
    options: {
      cwd: TEST_CWD,
      stdio: ['ignore', 'pipe', 'pipe'],
      throws: false,
      timeout: 2500,
    },
  })

  // terminal: true on darwin without keepStdinOpen wraps with script -q /dev/null
  resetMocks()
  mockState.platform = 'darwin'
  mockState.spawnHandler = () => createImmediateTask({ hasStdin: false })
  await runMcpCommand(
    { command: 'mcp-cli', args: ['login'] },
    { cwd: TEST_CWD, timeoutMs: 500, terminal: true },
  )
  assert.equal(mockState.spawnCalls[0]!.command, 'script')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '-q',
    '/dev/null',
    'mcp-cli',
    'login',
  ])

  // terminal: true on linux with single quotes in args and keepStdinOpen: true
  resetMocks()
  mockState.platform = 'linux'
  mockState.spawnHandler = () => createImmediateTask({ hasStdin: false })
  await runMcpCommand(
    { command: 'mcp-cli', args: ["it's"] },
    { cwd: TEST_CWD, timeoutMs: 500, terminal: true, keepStdinOpen: true },
  )
  assert.equal(mockState.spawnCalls[0]!.command, 'bash')
  assert.equal(mockState.spawnCalls[0]!.args[0], '-c')
  const bashScript = mockState.spawnCalls[0]!.args[1]!
  assert.match(bashScript, /exec 3< <\(exec sleep 86400 2>\/dev\/null\)/)
  assert.ok(
    bashScript.includes(
      `'script' '-q' '-e' '-c' ''\\''mcp-cli'\\'' '\\''it'\\''\\'\\'''\\''s'\\''' '/dev/null' <&3`,
    ),
  )
})

test('runMcpCommand streams stdout/stderr for authorization URLs and enforces MCP_OUTPUT_LIMIT', async () => {
  resetMocks()
  const deferred = createDeferredTask()
  mockState.spawnHandler = () => deferred.task
  const openedUrls: string[] = []

  const pending = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      authorizationHosts: ['auth.example.com'],
      openAuthorization: url => {
        openedUrls.push(url)
      },
    },
  )

  // Partial line first, then completed with newline, then a second URL that is ignored.
  deferred.task.process.stdout!.emit(
    'data',
    Buffer.from('Open https://auth.example.com/authorize'),
  )
  assert.equal(openedUrls.length, 0)
  deferred.task.process.stdout!.emit('data', Buffer.from('?state=1\nnext'))
  deferred.task.process.stderr!.emit(
    'data',
    Buffer.from('https://auth.example.com/oauth2?state=2\n'),
  )
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(openedUrls, ['https://auth.example.com/authorize?state=1'])

  deferred.resolve({ code: 0, stdout: 'done' })
  assert.equal((await pending).outcome, 'completed')

  // stderr with omitted authorizationHosts and rejected openAuthorization callback
  resetMocks()
  const errDeferred = createDeferredTask()
  mockState.spawnHandler = () => errDeferred.task
  const errPending = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      openAuthorization: async () => {
        throw new Error('browser failed')
      },
    },
  )
  // Emit URL from stderr with omitted authorizationHosts (nothing matches -> no open)
  errDeferred.task.process.stderr!.emit(
    'data',
    Buffer.from('https://auth.example.com/authorize\n'),
  )
  errDeferred.resolve({ code: 0, stdout: '' })
  assert.equal((await errPending).outcome, 'completed')

  // Rejected openAuthorization triggers stop('failed')
  resetMocks()
  const rejectDeferred = createDeferredTask()
  mockState.spawnHandler = () => rejectDeferred.task
  const rejectPending = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      authorizationHosts: ['auth.example.com'],
      openAuthorization: async () => {
        throw new Error('cannot open browser')
      },
    },
  )
  rejectDeferred.task.process.stderr!.emit(
    'data',
    Buffer.from('https://auth.example.com/oauth2\n'),
  )
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(rejectDeferred.signals, ['SIGTERM'])
  rejectDeferred.resolve({ code: 1, stdout: 'ignored' })
  assert.deepEqual(await rejectPending, {
    outcome: 'failed',
    code: 1,
    stdout: '',
  })

  // Exceeding MCP_OUTPUT_LIMIT triggers stop('output-limit') and ignores subsequent data
  resetMocks()
  const limitDeferred = createDeferredTask()
  mockState.spawnHandler = () => limitDeferred.task
  const limitPending = runMcpCommand(
    { command: 'mcp-cli', args: ['status'] },
    { cwd: TEST_CWD, timeoutMs: 2000 },
  )
  limitDeferred.task.process.stdout!.emit(
    'data',
    Buffer.alloc(MCP_OUTPUT_LIMIT + 1, 'a'),
  )
  limitDeferred.task.process.stderr!.emit('data', Buffer.from('after stop\n'))
  assert.deepEqual(limitDeferred.signals, ['SIGTERM'])
  limitDeferred.resolve({ code: null as unknown as undefined, stdout: 'cut' })
  const limitResult = await limitPending
  assert.equal(limitResult.outcome, 'output-limit')
  assert.equal(limitResult.stdout, '')
})

test('runMcpCommand handles timeout with SIGKILL escalation, kill failure, and synchronous abort', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  resetMocks()
  const timeoutDeferred = createDeferredTask()
  mockState.spawnHandler = () => timeoutDeferred.task
  const timeoutPending = runMcpCommand(
    { command: 'mcp-cli', args: ['hang'] },
    { cwd: TEST_CWD, timeoutMs: 500 },
  )
  t.mock.timers.tick(500)
  assert.deepEqual(timeoutDeferred.signals, ['SIGTERM'])
  t.mock.timers.tick(1000)
  assert.deepEqual(timeoutDeferred.signals, ['SIGTERM', 'SIGKILL'])
  timeoutDeferred.resolve({ code: undefined, stdout: 'partial' })
  assert.deepEqual(await timeoutPending, {
    outcome: 'timed-out',
    code: undefined,
    stdout: '',
  })

  // task.process.kill throwing turns stopped into 'failed'
  resetMocks()
  const killThrowsDeferred = createDeferredTask({
    killImpl: () => {
      throw new Error('kill failed')
    },
  })
  mockState.spawnHandler = () => killThrowsDeferred.task
  const killThrowsPending = runMcpCommand(
    { command: 'mcp-cli', args: ['hang'] },
    { cwd: TEST_CWD, timeoutMs: 500 },
  )
  t.mock.timers.tick(500)
  killThrowsDeferred.resolve({ code: 1, stdout: '' })
  assert.equal((await killThrowsPending).outcome, 'failed')

  // Abort event fired while waiting, plus subsequent timeout tick hitting stopped guard
  resetMocks()
  const abortController = new AbortController()
  const abortDeferred = createDeferredTask()
  mockState.spawnHandler = () => abortDeferred.task
  const abortPending = runMcpCommand(
    { command: 'mcp-cli', args: ['wait'] },
    { cwd: TEST_CWD, timeoutMs: 500, signal: abortController.signal },
  )
  abortController.abort()
  t.mock.timers.tick(500)
  assert.deepEqual(abortDeferred.signals, ['SIGTERM'])
  abortDeferred.resolve({ code: 0, stdout: 'x' })
  assert.equal((await abortPending).outcome, 'cancelled')

  // Abort triggered synchronously during spawn hits cancelIfAborted
  resetMocks()
  const syncAbortController = new AbortController()
  const syncAbortDeferred = createDeferredTask()
  mockState.spawnHandler = () => {
    syncAbortController.abort()
    return syncAbortDeferred.task
  }
  const syncAbortPending = runMcpCommand(
    { command: 'mcp-cli', args: ['wait'] },
    { cwd: TEST_CWD, timeoutMs: 500, signal: syncAbortController.signal },
  )
  assert.deepEqual(syncAbortDeferred.signals, ['SIGTERM'])
  syncAbortDeferred.resolve({ code: 0, stdout: '' })
  assert.equal((await syncAbortPending).outcome, 'cancelled')
})

test('runMcpCommand cleans up terminal process trees and handles cleanup failures', async () => {
  // Successful descendant cleanup
  resetMocks()
  const controller1 = new AbortController()
  const task1 = createDeferredTask({ pid: 200, hasStdin: false })
  const table: MockProcessEntry[] = [
    { pid: 200, ppid: 1, startedAt: 't0', command: 'script' },
    { pid: 201, ppid: 200, startedAt: 't1', command: 'child' },
    { pid: 999, ppid: 1, startedAt: 't2', command: 'unrelated' },
  ]
  mockState.spawnHandler = () => task1.task
  mockState.readProcessTable = () => table
  mockState.collectWithDescendants = () => new Set([200, 201])
  mockState.killProcesses = async () => []

  const pending1 = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      terminal: true,
      signal: controller1.signal,
    },
  )
  controller1.abort()
  task1.resolve({ code: 1, stdout: '' })
  const result1 = await pending1
  assert.equal(result1.outcome, 'cancelled')
  assert.equal(mockState.readProcessTableCalls, 1)
  assert.deepEqual(
    mockState.killProcessesCalls[0]!.map(entry => entry.pid),
    [201, 200],
  )

  // Survivors returned by killProcesses -> outcome becomes 'failed'
  resetMocks()
  const controller2 = new AbortController()
  const task2 = createDeferredTask({ pid: 200, hasStdin: false })
  mockState.spawnHandler = () => task2.task
  mockState.readProcessTable = () => table
  mockState.collectWithDescendants = () => new Set([200, 201])
  mockState.killProcesses = async () => [201]
  const pending2 = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      terminal: true,
      signal: controller2.signal,
    },
  )
  controller2.abort()
  task2.resolve({ code: 1, stdout: '' })
  assert.equal((await pending2).outcome, 'failed')

  // killProcesses rejects -> outcome becomes 'failed'
  resetMocks()
  const controller3 = new AbortController()
  const task3 = createDeferredTask({ pid: 200, hasStdin: false })
  mockState.spawnHandler = () => task3.task
  mockState.readProcessTable = () => table
  mockState.collectWithDescendants = () => new Set([200])
  mockState.killProcesses = async () => {
    throw new Error('killProcesses rejected')
  }
  const pending3 = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      terminal: true,
      signal: controller3.signal,
    },
  )
  controller3.abort()
  task3.resolve({ code: 1, stdout: '' })
  assert.equal((await pending3).outcome, 'failed')

  // readProcessTable throws synchronously -> outcome becomes 'failed'
  resetMocks()
  const controller4 = new AbortController()
  const task4 = createDeferredTask({ pid: 200, hasStdin: false })
  mockState.spawnHandler = () => task4.task
  mockState.readProcessTable = () => {
    throw new Error('ps failed')
  }
  const pending4 = runMcpCommand(
    { command: 'mcp-cli', args: ['auth'] },
    {
      cwd: TEST_CWD,
      timeoutMs: 2000,
      terminal: true,
      signal: controller4.signal,
    },
  )
  controller4.abort()
  task4.resolve({ code: 1, stdout: '' })
  assert.equal((await pending4).outcome, 'failed')
})

test('runMcpCommand projects failure diagnostics across all categories and redacts secrets', async () => {
  async function runDiagnosticCase(
    chunks: { stdout?: string; stderr?: string },
    options: {
      code?: number | undefined
      authorizationHosts?: readonly string[]
      abort?: boolean
    } = {},
  ) {
    resetMocks()
    const controller = new AbortController()
    const deferred = createDeferredTask()
    mockState.spawnHandler = () => deferred.task
    const pending = runMcpCommand(
      { command: 'mcp-cli', args: ['auth'] },
      {
        cwd: TEST_CWD,
        timeoutMs: 2000,
        captureFailureDiagnostics: true,
        ...(options.authorizationHosts
          ? { authorizationHosts: options.authorizationHosts }
          : {}),
        signal: controller.signal,
      },
    )
    if (chunks.stdout) {
      deferred.task.process.stdout!.emit('data', Buffer.from(chunks.stdout))
    }
    if (chunks.stderr) {
      deferred.task.process.stderr!.emit('data', Buffer.from(chunks.stderr))
    }
    if (options.abort) {
      controller.abort()
    }
    deferred.resolve({
      code: 'code' in options ? options.code : 1,
      stdout: chunks.stdout ?? '',
      stderr: chunks.stderr ?? '',
    })
    return pending
  }

  // Exit code 0 or undefined or non-completed outcome yields no diagnostic and empty stdout
  const okResult = await runDiagnosticCase({ stdout: 'all good' }, { code: 0 })
  assert.deepEqual(okResult, { outcome: 'completed', code: 0, stdout: '' })

  const undefinedCodeResult = await runDiagnosticCase(
    { stderr: 'terminated' },
    { code: undefined },
  )
  assert.equal(undefinedCodeResult.diagnostic, undefined)

  const abortedResult = await runDiagnosticCase(
    { stderr: 'cancelled' },
    { code: 1, abort: true },
  )
  assert.equal(abortedResult.outcome, 'cancelled')
  assert.equal(abortedResult.diagnostic, undefined)

  // oauth-registration with ANSI codes, URL/Bearer/long-token redaction, and 240-char cap
  const longToken = 'A'.repeat(48)
  const regResult = await runDiagnosticCase(
    {
      stderr: [
        'unrelated line',
        `\u001b[31mclient-registration failed\u001b[0m at https://auth.example.com/register?x=1   with Bearer tok123 and ${longToken} ${'pad '.repeat(60)}`,
      ].join('\n'),
    },
    {
      authorizationHosts: ['auth.example.com'],
    },
  )
  assert.equal(regResult.diagnostic?.category, 'oauth-registration')
  assert.equal(regResult.diagnostic?.exitCode, 1)
  assert.equal(regResult.diagnostic?.authorizationUrlObserved, false)
  assert.ok(regResult.diagnostic?.reason)
  assert.equal(regResult.diagnostic!.reason!.length, 240)
  assert.match(
    regResult.diagnostic!.reason!,
    /^client-registration failed at <url> with Bearer <redacted> and <redacted> /,
  )

  // oauth-registration where ANSI removal eliminates word boundary around DCR -> reason omitted
  const regNoLineResult = await runDiagnosticCase({
    stderr: 'DCR\u001b[31mfoo',
  })
  assert.deepEqual(regNoLineResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: false,
    category: 'oauth-registration',
  })

  // oauth-authorization
  const authResult = await runDiagnosticCase(
    {
      stdout: 'https://[bad https://auth.example.com/oauth2?code=abc',
      stderr: 'OAuth error: invalid_client for server',
    },
    { authorizationHosts: ['auth.example.com'] },
  )
  assert.deepEqual(authResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: true,
    category: 'oauth-authorization',
    nativeCode: 'invalid_client',
  })

  // configuration
  const configResult = await runDiagnosticCase({
    stderr: 'Error: no such MCP server configured',
  })
  assert.deepEqual(configResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: false,
    category: 'configuration',
  })

  // transport via nativeCode
  const transportNativeResult = await runDiagnosticCase({
    stderr: 'connect ECONNREFUSED 127.0.0.1:443',
  })
  assert.deepEqual(transportNativeResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: false,
    category: 'transport',
    nativeCode: 'ECONNREFUSED',
  })

  // transport via httpStatus
  const transportHttpResult = await runDiagnosticCase({
    stderr: 'Server responded HTTP/1.1 503 Service Unavailable',
  })
  assert.deepEqual(transportHttpResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: false,
    category: 'transport',
    httpStatus: 503,
  })

  // unknown
  const unknownResult = await runDiagnosticCase({
    stderr: 'something unexpected happened',
  })
  assert.deepEqual(unknownResult.diagnostic, {
    exitCode: 1,
    authorizationUrlObserved: false,
    category: 'unknown',
  })
})
