import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface KillTreeMockState {
  killCalls: Array<{ pid: number; signal: NodeJS.Signals | number | undefined }>
  killHandler: (
    pid: number,
    signal: NodeJS.Signals | number | undefined,
  ) => void
  platform: NodeJS.Platform
  spawnSyncCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnSyncResult: { status: number | null; stdout: string | null }
}

const MOCK_KEY = Symbol.for('vowen.test.killTreeMocks')

const mockState: KillTreeMockState = {
  killCalls: [],
  killHandler: () => {},
  platform: 'darwin',
  spawnSyncCalls: [],
  spawnSyncResult: { status: 0, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:kill-tree-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.killTreeMocks')]
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncResult
          }
        `,
      }
    }
    if (url === 'mock:kill-tree-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.killTreeMocks')]
          export default {
            get platform() {
              return state.platform
            },
            kill(pid, signal) {
              state.killCalls.push({ pid, signal })
              state.killHandler(pid, signal)
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/process/kill-tree.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:kill-tree-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:kill-tree-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectDescendantPids, killProcessTree } =
  await import('../../../../.vowen/scripts/process/kill-tree.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.killCalls.length = 0
  mockState.killHandler = () => {}
  mockState.platform = 'darwin'
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncResult = { status: 0, stdout: '' }
}

function fakeChild(partial: {
  pid?: number | undefined
  exitCode?: number | null | undefined
  signalCode?: NodeJS.Signals | null | undefined
}): ChildProcess {
  return {
    exitCode: partial.exitCode ?? null,
    signalCode: partial.signalCode ?? null,
    pid: partial.pid,
  } as unknown as ChildProcess
}

test('collectDescendantPids finds BFS descendants and ignores cycles', () => {
  const parents = new Map<number, number>([
    [11, 10],
    [12, 10],
    [21, 11],
    [10, 21],
    [99, 88],
  ])
  assert.deepEqual(collectDescendantPids(10, parents), [11, 12, 21])
  assert.deepEqual(collectDescendantPids(99, parents), [])
})

test('killProcessTree returns false for invalid numeric or exited ChildProcess targets', () => {
  resetMocks()
  assert.equal(killProcessTree(0), false)
  assert.equal(killProcessTree(1), false)
  assert.equal(killProcessTree(-10), false)
  assert.equal(killProcessTree(1.5), false)
  assert.equal(killProcessTree(Number.NaN), false)
  assert.equal(killProcessTree(fakeChild({ pid: 50, exitCode: 0 })), false)
  assert.equal(
    killProcessTree(fakeChild({ pid: 50, signalCode: 'SIGTERM' })),
    false,
  )
  assert.equal(killProcessTree(fakeChild({ pid: undefined })), false)
  assert.equal(killProcessTree(fakeChild({ pid: 1 })), false)
  assert.equal(mockState.killCalls.length, 0)
})

test('killProcessTree uses taskkill on win32 and returns status === 0', () => {
  resetMocks()
  mockState.platform = 'win32'
  mockState.spawnSyncResult = { status: 0, stdout: '' }
  assert.equal(killProcessTree(fakeChild({ pid: 500 })), true)
  assert.deepEqual(mockState.spawnSyncCalls, [
    {
      command: 'taskkill',
      args: ['/T', '/F', '/pid', '500'],
      options: { stdio: 'ignore' },
    },
  ])

  mockState.spawnSyncResult = { status: 1, stdout: '' }
  assert.equal(killProcessTree(501), false)
})

test('killProcessTree kills process group when detached on POSIX', () => {
  resetMocks()
  assert.equal(killProcessTree(42), true)
  assert.deepEqual(mockState.killCalls, [{ pid: -42, signal: 'SIGTERM' }])

  mockState.killCalls.length = 0
  assert.equal(killProcessTree(43, { signal: 'SIGKILL' }), true)
  assert.deepEqual(mockState.killCalls, [{ pid: -43, signal: 'SIGKILL' }])

  mockState.killHandler = () => {
    throw new Error('ESRCH')
  }
  assert.equal(killProcessTree(44), false)
})

test('killProcessTree kills descendants then root when detached is false on POSIX', () => {
  resetMocks()
  mockState.spawnSyncResult = {
    status: 0,
    stdout: '  PID  PPID\n 101 100\n 102 101\n\n 200 1\n',
  }
  mockState.killHandler = pid => {
    if (pid === 101) {
      throw new Error('already exited')
    }
  }
  assert.equal(
    killProcessTree(100, { detached: false, signal: 'SIGKILL' }),
    true,
  )
  assert.deepEqual(mockState.spawnSyncCalls, [
    {
      command: 'ps',
      args: ['-eo', 'pid=,ppid='],
      options: { encoding: 'utf8' },
    },
  ])
  assert.deepEqual(mockState.killCalls, [
    { pid: 101, signal: 'SIGKILL' },
    { pid: 102, signal: 'SIGKILL' },
    { pid: 100, signal: 'SIGKILL' },
  ])

  resetMocks()
  mockState.spawnSyncResult = { status: 1, stdout: null }
  assert.equal(killProcessTree(100, { detached: false }), true)
  assert.deepEqual(mockState.killCalls, [{ pid: 100, signal: 'SIGTERM' }])

  mockState.killHandler = () => {
    throw new Error('EPERM')
  }
  assert.equal(killProcessTree(100, { detached: false }), false)
})
