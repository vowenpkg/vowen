import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as CommandModule from '../../../../.vowen/scripts/worktree/command.mts'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

class FakeChildProcess extends EventEmitter {
  killedWith: string | undefined
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdinChunks: Buffer[] = []

  constructor() {
    super()
    this.stdin.on('data', chunk => {
      this.stdinChunks.push(Buffer.from(chunk))
    })
  }

  kill(signal?: string): boolean {
    this.killedWith = signal
    return true
  }
}

interface CommandMockState {
  spawnCalls: SpawnCall[]
  spawnImpl?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => FakeChildProcess)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeCommandMocks')
const mockState: CommandMockState = {
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const COMMAND_URL = pathToFileURL(
  path.join(process.cwd(), '.vowen/scripts/worktree/command.mts'),
).href

const MOCK_CHILD_PROCESS_URL = 'mock:worktree-command-child-process'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_PROCESS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realChildProcess from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.worktreeCommandMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args: [...args], options })
            if (state.spawnImpl) {
              return state.spawnImpl(command, args, options)
            }
            return realChildProcess.spawn(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === COMMAND_URL &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: MOCK_CHILD_PROCESS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createWorktreeCommand,
  MAX_WORKTREE_SWEEP_BUDGET_MS,
  WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
} = (await import(COMMAND_URL)) as typeof CommandModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  mockState.spawnCalls = []
  mockState.spawnImpl = undefined
  t.after(() => {
    mockState.spawnCalls = []
    mockState.spawnImpl = undefined
  })
}

test('createWorktreeCommand enforces budget exhaustion and removal reserve', async t => {
  resetMocks(t)
  assert.equal(MAX_WORKTREE_SWEEP_BUDGET_MS, 900_000)
  assert.equal(WORKTREE_REMOVAL_RECOVERY_RESERVE_MS, 30_000)

  const now = 100_000
  t.mock.method(Date, 'now', () => now)

  const exhausted = createWorktreeCommand(now)
  assert.deepEqual(
    await exhausted(['status'], '/tmp'),
    Object.assign(Object.create(null), {
      code: 1,
      stderr: 'worktree sweep budget exhausted',
      stdout: '',
    }),
  )
  assert.equal(mockState.spawnCalls.length, 0)

  const lowBudget = createWorktreeCommand(
    now + WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
  )
  assert.deepEqual(
    await lowBudget(['worktree', 'remove', '/tmp/wt'], '/tmp'),
    Object.assign(Object.create(null), {
      code: 1,
      stderr: 'worktree removal skipped: recovery budget unavailable',
      stdout: '',
    }),
  )
  assert.equal(mockState.spawnCalls.length, 0)
})

test('createWorktreeCommand executes real and mocked processes with GIT_ENV, stdin, and timeout routing', async t => {
  resetMocks(t)

  // Real child execution using process.execPath (non-git command)
  const realCmd = createWorktreeCommand(Date.now() + 10_000)
  const realResult = await realCmd(
    [
      '-e',
      'let s=""; process.stdin.on("data", c => s += c); process.stdin.on("end", () => { process.stdout.write("out:" + s); process.stderr.write("err"); });',
    ],
    process.cwd(),
    process.execPath,
    'hello',
  )
  assert.equal(realResult.code, 0)
  assert.equal(realResult.stdout, 'out:hello')
  assert.equal(realResult.stderr, 'err')
  assert.equal(mockState.spawnCalls[0]?.options['env'], undefined)

  // Mocked git commands covering removal, commit, checkout-index --stdin, and probe + null code
  mockState.spawnCalls = []
  mockState.spawnImpl = (_command, args) => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.stdout.write('ok-out')
      child.stderr.write('ok-err')
      child.emit('close', args[0] === 'commit' ? null : 0)
    })
    return child
  }

  const now = 1_000_000
  t.mock.method(Date, 'now', () => now)
  const timeouts: number[] = []
  const origSetTimeout = globalThis.setTimeout
  t.mock.method(
    globalThis,
    'setTimeout',
    (fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== undefined && ms >= 1000) {
        timeouts.push(ms)
      }
      return origSetTimeout(fn, ms, ...rest)
    },
  )

  const gitCmd = createWorktreeCommand(now + 200_000)
  const removeRes = await gitCmd(['worktree', 'remove', '/tmp/wt'], '/repo')
  assert.equal(removeRes.code, 0)
  assert.equal(removeRes.stdout, 'ok-out')
  assert.equal(removeRes.stderr, 'ok-err')
  const gitEnv = mockState.spawnCalls[0]?.options['env'] as Record<
    string,
    string
  >
  assert.equal(gitEnv['GIT_NO_LAZY_FETCH'], '1')
  assert.equal(gitEnv['GIT_OPTIONAL_LOCKS'], '0')
  assert.equal(gitEnv['GIT_TERMINAL_PROMPT'], '0')

  const commitRes = await gitCmd(['commit', '-m', 'msg'], '/repo')
  assert.equal(commitRes.code, 1)

  const recoveryRes = await gitCmd(
    ['checkout-index', '--stdin'],
    '/repo',
    'git',
    'file.txt\n',
  )
  assert.equal(recoveryRes.code, 0)

  const probeRes = await gitCmd(['status'], '/repo')
  assert.equal(probeRes.code, 0)

  assert.deepEqual(timeouts, [
    200_000 - WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
    120_000,
    200_000,
    5000,
  ])
})

test('createWorktreeCommand handles spawn errors, synchronous throw, and timeouts', async t => {
  resetMocks(t)

  const cmd = createWorktreeCommand(Date.now() + 60_000)

  // Child emits numeric error
  mockState.spawnImpl = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.emit(
        'error',
        Object.assign(new Error('failed'), { code: 127, stderr: 'bad cmd' }),
      )
    })
    return child
  }
  assert.deepEqual(
    await cmd(['status'], '/repo'),
    Object.assign(Object.create(null), {
      code: 127,
      stderr: 'bad cmd',
      stdout: '',
    }),
  )

  // Synchronous non-object throw from spawn
  mockState.spawnImpl = () => {
    throw 'boom-string'
  }
  assert.deepEqual(
    await cmd(['status'], '/repo'),
    Object.assign(Object.create(null), {
      code: 1,
      stderr: 'boom-string',
      stdout: '',
    }),
  )

  // Timeout triggers SIGTERM and ETIMEDOUT failure with captured stderr
  mockState.spawnImpl = () => {
    const child = new FakeChildProcess()
    child.stderr.write('partial stderr')
    const origKill = child.kill.bind(child)
    child.kill = signal => {
      const ok = origKill(signal)
      queueMicrotask(() => child.emit('close', null))
      return ok
    }
    return child
  }

  const tinyBudgetCmd = createWorktreeCommand(Date.now() + 30)
  const timedOut = await tinyBudgetCmd(['status'], '/repo', 'custom-bin')
  assert.equal(timedOut.code, 1)
  assert.equal(timedOut.stderr, 'partial stderr')
  assert.equal(timedOut.stdout, '')
})
