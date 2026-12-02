import assert from 'node:assert/strict'
import { spawn as realSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import os from 'node:os'
import process from 'node:process'
import test, { mock } from 'node:test'

import type { ChildProcessWithoutNullStreams } from 'node:child_process'

interface MockStream {
  destroyed: boolean
  destroy(): void
}

interface FakeChild extends EventEmitter {
  pid: number | undefined
  stdin: MockStream
  stdout: MockStream
  stderr: MockStream
  unrefCalled: boolean
  unref(): void
}

interface ProcessMockState {
  isWin32: boolean
  killHandler: (pid: number, signal?: NodeJS.Signals | 0) => boolean
  sleepHandler: (ms: number) => Promise<void>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => ChildProcessWithoutNullStreams
}

const MOCK_KEY = Symbol.for('vowen.test.claudeProcessMocks')
const realKill = process.kill.bind(process)

const mockState: ProcessMockState = {
  isWin32: false,
  killHandler: (pid, signal) => realKill(pid, signal),
  sleepHandler: async () => undefined,
  spawnHandler: (command, args, options) =>
    realSpawn(command, [...args], options) as ChildProcessWithoutNullStreams,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:process-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeProcessMocks')]
          export function isWin32() {
            return state.isWin32
          }
        `,
      }
    }
    if (url === 'mock:process-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeProcessMocks')]
          export function spawn(command, args, options) {
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:process-node-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeProcessMocks')]
          export default {
            kill(pid, signal) {
              return state.killHandler(pid, signal)
            },
          }
        `,
      }
    }
    if (url === 'mock:process-timers-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeProcessMocks')]
          export function setTimeout(ms) {
            return state.sleepHandler(ms)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/process.mts')) {
      if (specifier === '../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:process-platform' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:process-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:process-node-process' }
      }
      if (specifier === 'node:timers/promises') {
        return { shortCircuit: true, url: 'mock:process-timers-promises' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  releaseClaudeNativeProcess,
  spawnClaudeNativeProcess,
  waitForClaudeNativeCompletion,
} = await import('../../../../../.vowen/scripts/mcp/claude/process.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.isWin32 = false
  mockState.killHandler = (pid, signal) => realKill(pid, signal)
  mockState.sleepHandler = async () => undefined
  mockState.spawnHandler = (command, args, options) =>
    realSpawn(command, [...args], options) as ChildProcessWithoutNullStreams
}

function makeFakeChild(pid: number | undefined = 4242): FakeChild {
  const child = new EventEmitter() as FakeChild
  const makeStream = (): MockStream => ({
    destroyed: false,
    destroy() {
      this.destroyed = true
    },
  })
  child.pid = pid
  child.stdin = makeStream()
  child.stdout = makeStream()
  child.stderr = makeStream()
  child.unrefCalled = false
  child.unref = () => {
    child.unrefCalled = true
  }
  return child
}

function makeErrnoError(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException
  error.code = code
  return error
}

test('releaseClaudeNativeProcess destroys stdio streams and unrefs child', () => {
  const child = makeFakeChild()
  releaseClaudeNativeProcess(child)
  assert.equal(child.stdin.destroyed, true)
  assert.equal(child.stdout.destroyed, true)
  assert.equal(child.stderr.destroyed, true)
  assert.equal(child.unrefCalled, true)
})

test('waitForClaudeNativeCompletion handles pre-aborted and async-aborted signals', async () => {
  assert.equal(
    await waitForClaudeNativeCompletion(AbortSignal.abort('closed')),
    'closed',
  )
  assert.equal(
    await waitForClaudeNativeCompletion(AbortSignal.abort('cleanup-failed')),
    'cleanup-failed',
  )

  const controller = new AbortController()
  const pending = waitForClaudeNativeCompletion(controller.signal)
  queueMicrotask(() => controller.abort('error'))
  assert.equal(await pending, 'error')
})

test('spawnClaudeNativeProcess returns undefined on win32', () => {
  resetMocks()
  mockState.isWin32 = true
  assert.equal(
    spawnClaudeNativeProcess('claude', [], os.tmpdir(), {}),
    undefined,
  )
})

test('spawnClaudeNativeProcess spawns and terminates a real short-lived process', async () => {
  resetMocks()
  mockState.sleepHandler = ms =>
    new Promise(resolve => {
      setTimeout(resolve, Math.min(ms, 25))
    })
  const spawned = spawnClaudeNativeProcess(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 5000)'],
    os.tmpdir(),
    process.env,
  )
  assert.ok(spawned)
  assert.equal(spawned.completion.aborted, false)

  await spawned.terminate()
  assert.equal(spawned.completion.aborted, true)
  assert.equal(spawned.completion.reason, 'closed')
})

test('spawnClaudeNativeProcess handles child error event and missing pid', async () => {
  resetMocks()
  const child = makeFakeChild(undefined)
  mockState.spawnHandler = () =>
    child as unknown as ChildProcessWithoutNullStreams

  const spawned = spawnClaudeNativeProcess(
    'claude',
    ['--version'],
    os.tmpdir(),
    {},
  )
  assert.ok(spawned)

  child.emit('error', new Error('ENOENT'))
  assert.equal(await waitForClaudeNativeCompletion(spawned.completion), 'error')
  await spawned.terminate()
})

test('terminateProcessGroup exits cleanly when SIGTERM sees ESRCH and rethrows other errors', async () => {
  resetMocks()
  const child = makeFakeChild(9001)
  mockState.spawnHandler = () =>
    child as unknown as ChildProcessWithoutNullStreams
  mockState.killHandler = () => {
    throw makeErrnoError('ESRCH')
  }

  const spawned = spawnClaudeNativeProcess('claude', [], os.tmpdir(), {})
  assert.ok(spawned)
  queueMicrotask(() => child.emit('close'))
  await spawned.terminate()

  const childErr = makeFakeChild(9002)
  mockState.spawnHandler = () =>
    childErr as unknown as ChildProcessWithoutNullStreams
  mockState.killHandler = () => {
    throw makeErrnoError('EPERM')
  }

  const spawnedErr = spawnClaudeNativeProcess('claude', [], os.tmpdir(), {})
  assert.ok(spawnedErr)
  await assert.rejects(() => spawnedErr.terminate(), { code: 'EPERM' })
})

test('terminateProcessGroup polls with sleep during TERM grace and handles EPERM and EINVAL', async () => {
  resetMocks()
  let now = 1000
  mock.method(Date, 'now', () => now)

  const child = makeFakeChild(9003)
  mockState.spawnHandler = () =>
    child as unknown as ChildProcessWithoutNullStreams

  const killCalls: Array<{
    pid: number
    signal: NodeJS.Signals | 0 | undefined
  }> = []
  let probeCount = 0
  mockState.sleepHandler = async () => {
    now += 25
  }
  mockState.killHandler = (pid, signal) => {
    killCalls.push({ pid, signal })
    if (signal === 0) {
      probeCount += 1
      if (probeCount === 1) {
        return true
      }
      if (probeCount === 2) {
        throw makeErrnoError('EPERM')
      }
      throw makeErrnoError('ESRCH')
    }
    return true
  }

  const spawned = spawnClaudeNativeProcess('claude', [], os.tmpdir(), {})
  assert.ok(spawned)
  queueMicrotask(() => child.emit('close'))
  await spawned.terminate()
  assert.equal(killCalls[0]?.signal, 'SIGTERM')
  assert.equal(
    killCalls.some(c => c.signal === 'SIGKILL'),
    false,
  )

  const childInvalid = makeFakeChild(9004)
  mockState.spawnHandler = () =>
    childInvalid as unknown as ChildProcessWithoutNullStreams
  mockState.killHandler = (_pid, signal) => {
    if (signal === 0) {
      throw makeErrnoError('EINVAL')
    }
    return true
  }
  const spawnedInvalid = spawnClaudeNativeProcess('claude', [], os.tmpdir(), {})
  assert.ok(spawnedInvalid)
  await assert.rejects(() => spawnedInvalid.terminate(), { code: 'EINVAL' })
})

test('terminateProcessGroup escalates to SIGKILL after TERM grace and throws if still alive', async () => {
  resetMocks()
  let now = 5000
  mock.method(Date, 'now', () => now)

  const child = makeFakeChild(9005)
  mockState.spawnHandler = () =>
    child as unknown as ChildProcessWithoutNullStreams

  let sigkillSent = false
  mockState.sleepHandler = async () => {
    now += 600
  }
  mockState.killHandler = (_pid, signal) => {
    if (signal === 'SIGKILL') {
      sigkillSent = true
      return true
    }
    if (signal === 0 && sigkillSent) {
      throw makeErrnoError('ESRCH')
    }
    return true
  }

  const spawned = spawnClaudeNativeProcess('claude', [], os.tmpdir(), {})
  assert.ok(spawned)
  queueMicrotask(() => child.emit('close'))
  await spawned.terminate()
  assert.equal(sigkillSent, true)

  now = 10_000
  const stubbornChild = makeFakeChild(9006)
  mockState.spawnHandler = () =>
    stubbornChild as unknown as ChildProcessWithoutNullStreams
  mockState.killHandler = () => true

  const spawnedStubborn = spawnClaudeNativeProcess(
    'claude',
    [],
    os.tmpdir(),
    {},
  )
  assert.ok(spawnedStubborn)
  await assert.rejects(() => spawnedStubborn.terminate(), {
    message: /native Claude cleanup failed/,
  })
})
