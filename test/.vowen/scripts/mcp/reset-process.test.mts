import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type {
  ListenEndpoint,
  ProcessEntry,
} from '../../../../.vowen/scripts/mcp/reset-process.mts'

const MOCK_KEY = Symbol.for('vowen.test.mcpResetProcessMocks')

interface SpawnSyncResult {
  error?: NodeJS.ErrnoException
  status: number | null
  stdout: string | Buffer | null | undefined
  stderr: string | Buffer | null | undefined
}

interface ResetProcessMockState {
  logs: Array<{ level: string; message: string }>
  sleepCalls: number[]
  spawnCalls: Array<{ command: string; args: string[]; options: unknown }>
  spawnSyncHandler: (
    command: string,
    args: string[],
    options: unknown,
  ) => SpawnSyncResult
}

const mockState: ResetProcessMockState = {
  logs: [],
  sleepCalls: [],
  spawnCalls: [],
  spawnSyncHandler: () => ({ status: 0, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:reset-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpResetProcessMocks')]
          export async function setTimeout(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:reset-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpResetProcessMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:reset-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpResetProcessMocks')]
          export function getScriptLogger() {
            const push = level => message => state.logs.push({ level, message })
            return {
              info: push('info'),
              log: push('log'),
              warn: push('warn'),
              error: push('error'),
              fail: push('fail'),
              success: push('success'),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/reset-process.mts')) {
      if (specifier === 'node:timers/promises') {
        return { shortCircuit: true, url: 'mock:reset-timers' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:reset-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:reset-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectAncestorPids,
  collectWithDescendants,
  killProcesses,
  parseListenPort,
  parseLsofFields,
  parseProcessTable,
  readCwds,
  readListenEndpoints,
  readProcessTable,
  verifyReleasedEndpoints,
} = await import('../../../../.vowen/scripts/mcp/reset-process.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.logs = []
  mockState.sleepCalls = []
  mockState.spawnCalls = []
  mockState.spawnSyncHandler = () => ({ status: 0, stdout: '', stderr: '' })
}

function makeEsrchError(): NodeJS.ErrnoException {
  const err = new Error('ESRCH') as NodeJS.ErrnoException
  err.code = 'ESRCH'
  return err
}

function formatPsOutput(entries: readonly ProcessEntry[]): string {
  return entries
    .map(
      entry => `${entry.pid} ${entry.ppid} ${entry.startedAt} ${entry.command}`,
    )
    .join('\n')
}

test('parseProcessTable parses valid ps rows and skips invalid lines', () => {
  const output = [
    '  PID  PPID STARTED                  COMMAND',
    '',
    '  101     1 Mon Nov 28 10:00:00 2026 node server.mjs --port 8080\r',
    'malformed line',
    '202 101 Tue Nov 29 01:02:03 2026 /usr/bin/mcp --stdio',
  ].join('\n')

  assert.deepEqual(parseProcessTable(output), [
    {
      pid: 101,
      ppid: 1,
      startedAt: 'Mon Nov 28 10:00:00 2026',
      command: 'node server.mjs --port 8080',
    },
    {
      pid: 202,
      ppid: 101,
      startedAt: 'Tue Nov 29 01:02:03 2026',
      command: '/usr/bin/mcp --stdio',
    },
  ])
})

test('collectAncestorPids walks parent chain and handles cycles and non-positive pids', () => {
  const entries = [
    { pid: 10, ppid: 5 },
    { pid: 5, ppid: 1 },
    { pid: 1, ppid: 0 },
  ]
  assert.deepEqual(collectAncestorPids(entries, 10), new Set([10, 5, 1]))
  assert.deepEqual(collectAncestorPids(entries, 0), new Set())

  const cyclic = [
    { pid: 2, ppid: 3 },
    { pid: 3, ppid: 2 },
  ]
  assert.deepEqual(collectAncestorPids(cyclic, 2), new Set([2, 3]))
})

test('collectWithDescendants expands tree, multiple siblings, and cycles', () => {
  const entries = [
    { pid: 10, ppid: 1 },
    { pid: 20, ppid: 10 },
    { pid: 21, ppid: 10 },
    { pid: 30, ppid: 20 },
    { pid: 10, ppid: 30 },
  ]
  assert.deepEqual(
    collectWithDescendants(entries, new Set([10])),
    new Set([10, 20, 21, 30]),
  )
  assert.deepEqual(collectWithDescendants(entries, new Set()), new Set())
  assert.deepEqual(
    collectWithDescendants(entries, new Set([99])),
    new Set([99]),
  )
})

test('parseLsofFields parses p/n records and rejects malformed records', () => {
  const parsed = parseLsofFields(
    'p10\nf3\nn/tmp/a\np10\nn/tmp/b\np20\nn127.0.0.1:80\n',
  )
  assert.deepEqual(
    parsed,
    new Map([
      [10, ['/tmp/a', '/tmp/b']],
      [20, ['127.0.0.1:80']],
    ]),
  )

  for (const invalidP of ['p0', 'p-1', 'p01', 'pabc', 'p']) {
    assert.throws(
      () => parseLsofFields(invalidP),
      /Could not parse MCP process details from lsof/,
    )
  }

  for (const invalidN of ['n/tmp', 'p10\nn']) {
    assert.throws(
      () => parseLsofFields(invalidN),
      /expected a value after a valid p record/,
    )
  }
})

test('parseListenPort validates TCP port bounds', () => {
  assert.equal(parseListenPort('127.0.0.1:8080'), 8080)
  assert.equal(parseListenPort('[::1]:1'), 1)
  assert.equal(parseListenPort('*:65535'), 65_535)
  assert.equal(parseListenPort('127.0.0.1:0'), undefined)
  assert.equal(parseListenPort('127.0.0.1:65536'), undefined)
  assert.equal(parseListenPort('127.0.0.1:-1'), undefined)
  assert.equal(parseListenPort('127.0.0.1:1.5'), undefined)
  assert.equal(parseListenPort('127.0.0.1:abc'), undefined)
  assert.equal(parseListenPort('invalid'), undefined)
})

test('readProcessTable parses ps output and handles command errors', () => {
  resetMocks()
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: '42 1 Mon Nov 28 10:00:00 2026 node mcp.mjs\n',
    stderr: '',
  })
  assert.deepEqual(readProcessTable(), [
    {
      pid: 42,
      ppid: 1,
      startedAt: 'Mon Nov 28 10:00:00 2026',
      command: 'node mcp.mjs',
    },
  ])
  assert.equal(mockState.spawnCalls[0]?.command, 'ps')

  const enoent = new Error('missing ps') as NodeJS.ErrnoException
  enoent.code = 'ENOENT'
  mockState.spawnSyncHandler = () => ({
    error: enoent,
    status: null,
    stdout: undefined,
    stderr: Buffer.from(''),
  })
  assert.throws(() => readProcessTable(), /failed with ENOENT/)

  mockState.spawnSyncHandler = () => ({
    error: new Error('plain failure'),
    status: null,
    stdout: null,
    stderr: null,
  })
  assert.throws(() => readProcessTable(), /failed with plain failure/)

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: '',
    stderr: '',
  })
  assert.throws(() => readProcessTable(), /returned empty output/)

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: Buffer.from('PID PPID STARTED COMMAND\n'),
    stderr: '',
  })
  assert.throws(() => readProcessTable(), /returned no recognized rows/)

  mockState.spawnSyncHandler = () => ({
    status: null,
    stdout: '',
    stderr: 'boom',
  })
  assert.throws(
    () => readProcessTable(),
    /returned status unknown; expected 0\./,
  )
})

test('readCwds and readListenEndpoints handle empty input, matches, no-matches, and errors', () => {
  resetMocks()
  assert.deepEqual(readCwds([]), new Map())
  assert.deepEqual(readListenEndpoints([]), new Map())
  assert.equal(mockState.spawnCalls.length, 0)

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'p10\nn/repo/a\np20\nn/repo/b\n',
    stderr: '',
  })
  assert.deepEqual(
    readCwds([10, 20]),
    new Map([
      [10, ['/repo/a']],
      [20, ['/repo/b']],
    ]),
  )

  mockState.spawnSyncHandler = () => ({
    status: 1,
    stdout: '',
    stderr: '',
  })
  assert.deepEqual(readCwds([10]), new Map())

  mockState.spawnSyncHandler = () => ({
    status: 1,
    stdout: '',
    stderr: 'lsof warning',
  })
  assert.throws(
    () => readCwds([10]),
    /returned status 1; expected 0 or an empty status 1/,
  )

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'f3\n',
    stderr: '',
  })
  assert.throws(() => readCwds([10]), /returned no recognized fields/)

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'p10\nn127.0.0.1:3000\np20\n',
    stderr: '',
  })
  assert.deepEqual(
    readListenEndpoints([10, 20]),
    new Map([[10, [{ address: '127.0.0.1:3000', port: 3000 }]]]),
  )

  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'p10\nn127.0.0.1:badport\n',
    stderr: '',
  })
  assert.throws(
    () => readListenEndpoints([10]),
    /Could not parse an MCP listen endpoint from lsof/,
  )
})

test('verifyReleasedEndpoints succeeds when free and throws on conflicting listeners', () => {
  resetMocks()
  const endpoint: ListenEndpoint = { address: '127.0.0.1:8080', port: 8080 }

  mockState.spawnSyncHandler = () => ({ status: 1, stdout: '', stderr: '' })
  verifyReleasedEndpoints([endpoint])
  assert.deepEqual(mockState.logs, [
    { level: 'success', message: 'Listen address 127.0.0.1:8080 is free.' },
  ])

  resetMocks()
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: 'p99\nn127.0.0.2:8080\n',
    stderr: '',
  })
  verifyReleasedEndpoints([endpoint])
  assert.equal(mockState.logs[0]?.level, 'success')

  for (const [target, active] of [
    ['127.0.0.1:8080', 'p55\nn127.0.0.1:8080\n'],
    ['*:8080', 'p55\nn127.0.0.1:8080\np66\nn127.0.0.2:8080\n'],
    ['127.0.0.1:8080', 'p55\nn[::0]:8080\n'],
  ] as const) {
    resetMocks()
    mockState.spawnSyncHandler = () => ({
      status: 0,
      stdout: active,
      stderr: '',
    })
    assert.throws(
      () => verifyReleasedEndpoints([{ address: target, port: 8080 }]),
      /Could not free listen address/,
    )
  }
})

test('killProcesses handles empty input, immediate exit, changed identity, and vanished pids', async t => {
  resetMocks()
  assert.deepEqual(await killProcesses([]), [])
  assert.equal(mockState.spawnCalls.length, 0)

  const entryA: ProcessEntry = {
    pid: 100,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node a.mjs',
  }
  const entryB: ProcessEntry = {
    pid: 200,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node b.mjs',
  }
  const entryC: ProcessEntry = {
    pid: 300,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node c.mjs',
  }

  let psCount = 0
  mockState.spawnSyncHandler = () => {
    psCount += 1
    if (psCount === 1) {
      return {
        status: 0,
        stdout: formatPsOutput([
          entryA,
          { ...entryB, command: 'node reused.mjs' },
        ]),
        stderr: '',
      }
    }
    return {
      status: 0,
      stdout: formatPsOutput([entryA]),
      stderr: '',
    }
  }

  const signals: Array<{
    pid: number
    signal: number | NodeJS.Signals | undefined
  }> = []
  t.mock.method(
    process,
    'kill',
    (pid: number, signal?: number | NodeJS.Signals) => {
      signals.push({ pid, signal })
      if (signal === 0) {
        throw makeEsrchError()
      }
      return true
    },
  )

  const remaining = await killProcesses([entryA, entryB, entryC])
  assert.deepEqual(remaining, [])
  assert.deepEqual(signals, [
    { pid: 100, signal: 'SIGTERM' },
    { pid: 100, signal: 0 },
  ])
  assert.ok(
    mockState.logs.some(
      log =>
        log.level === 'warn' && log.message.includes('Skipping reused pid 200'),
    ),
  )
  assert.deepEqual(mockState.sleepCalls, [])
})

test('killProcesses polls until exit before deadline', async t => {
  resetMocks()
  const entry: ProcessEntry = {
    pid: 101,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node poll.mjs',
  }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: formatPsOutput([entry]),
    stderr: '',
  })

  let now = 1000
  t.mock.method(Date, 'now', () => now)

  let aliveChecks = 0
  const signals: Array<number | NodeJS.Signals | undefined> = []
  t.mock.method(
    process,
    'kill',
    (_pid: number, signal?: number | NodeJS.Signals) => {
      signals.push(signal)
      if (signal === 'SIGTERM') {
        return true
      }
      if (signal === 0) {
        aliveChecks += 1
        if (aliveChecks === 1) {
          now += 250
          return true
        }
        throw makeEsrchError()
      }
      return true
    },
  )

  const remaining = await killProcesses([entry])
  assert.deepEqual(remaining, [])
  assert.deepEqual(mockState.sleepCalls, [250])
  assert.deepEqual(signals, ['SIGTERM', 0, 0])
})

test('killProcesses escalates to SIGKILL after deadline and reports unkillable pids', async t => {
  resetMocks()
  const entry: ProcessEntry = {
    pid: 102,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node stubborn.mjs',
  }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: formatPsOutput([entry]),
    stderr: '',
  })

  let now = 1000
  t.mock.method(Date, 'now', () => {
    now += 6000
    return now
  })

  const signals: Array<number | NodeJS.Signals | undefined> = []
  t.mock.method(
    process,
    'kill',
    (_pid: number, signal?: number | NodeJS.Signals) => {
      signals.push(signal)
      return true
    },
  )

  const stubbornRemaining = await killProcesses([entry])
  assert.deepEqual(stubbornRemaining, [102])
  assert.deepEqual(mockState.sleepCalls, [500])
  assert.deepEqual(signals, ['SIGTERM', 0, 'SIGKILL', 0])

  resetMocks()
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: formatPsOutput([entry]),
    stderr: '',
  })
  now = 1000
  const diedSignals: Array<number | NodeJS.Signals | undefined> = []
  t.mock.method(
    process,
    'kill',
    (_pid: number, signal?: number | NodeJS.Signals) => {
      diedSignals.push(signal)
      if (signal === 'SIGKILL') {
        throw makeEsrchError()
      }
      if (signal === 0 && diedSignals.includes('SIGKILL')) {
        throw makeEsrchError()
      }
      return true
    },
  )

  const killedRemaining = await killProcesses([entry])
  assert.deepEqual(killedRemaining, [])
  assert.deepEqual(mockState.sleepCalls, [500])
})

test('killProcesses rethrows non-ESRCH errors from trySignal and isAlive', async t => {
  resetMocks()
  const entry: ProcessEntry = {
    pid: 103,
    ppid: 1,
    startedAt: 'Mon Nov 28 10:00:00 2026',
    command: 'node eperm.mjs',
  }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: formatPsOutput([entry]),
    stderr: '',
  })

  const makeEperm = (): NodeJS.ErrnoException => {
    const err = new Error('EPERM') as NodeJS.ErrnoException
    err.code = 'EPERM'
    return err
  }

  t.mock.method(process, 'kill', () => {
    throw makeEperm()
  })
  await assert.rejects(() => killProcesses([entry]), /EPERM/)

  t.mock.method(
    process,
    'kill',
    (_pid: number, signal?: number | NodeJS.Signals) => {
      if (signal === 0) {
        throw makeEperm()
      }
      return true
    },
  )
  await assert.rejects(() => killProcesses([entry]), /EPERM/)
})
