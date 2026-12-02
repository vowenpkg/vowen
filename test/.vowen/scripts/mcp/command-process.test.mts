import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface CommandProcessMockState {
  abortSignal: AbortSignal | undefined
  resolveOverride:
    | ((
        command: string,
        options?: Record<string, unknown>,
      ) => {
        binPath: string | undefined
        env: NodeJS.ProcessEnv
        searchPath: string
        trusted: boolean
        unsafeEntries: string[]
      })
    | undefined
  spawnOverride:
    | ((
        command: string,
        args: string[],
        options: Record<string, unknown>,
      ) => FakeChildProcess)
    | undefined
  win32: boolean | undefined
}

interface FakeChildProcess extends EventEmitter {
  exitCode: number | null
  kill: (signal?: NodeJS.Signals | number) => boolean
  pid: number | undefined
  signalCode: NodeJS.Signals | null
  stderr: PassThrough
  stdout: PassThrough
  unref: () => void
}

const MOCK_KEY = Symbol.for('vowen.test.mcpCommandProcessMocks')
const mockState: CommandProcessMockState = {
  abortSignal: undefined,
  resolveOverride: undefined,
  spawnOverride: undefined,
  win32: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'mcp/command-process.mts'),
).href
const ABORT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/abort.mts'),
).href
const PLATFORM_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'constants/platform.mts'),
).href
const SANITIZE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'exe/path/sanitize.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './abort.mts') {
        return { shortCircuit: true, url: 'mock:mcp-command-abort' }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:mcp-command-platform' }
      }
      if (specifier === '../exe/path/sanitize.mts') {
        return { shortCircuit: true, url: 'mock:mcp-command-sanitize' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:mcp-command-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-command-abort') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { getAbortSignal as realGetAbortSignal } from ${JSON.stringify(ABORT_URL)}
          const state = globalThis[Symbol.for('vowen.test.mcpCommandProcessMocks')]
          export function getAbortSignal() {
            return state.abortSignal ?? realGetAbortSignal()
          }
        `,
      }
    }
    if (url === 'mock:mcp-command-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { isWin32 as realIsWin32 } from ${JSON.stringify(PLATFORM_URL)}
          const state = globalThis[Symbol.for('vowen.test.mcpCommandProcessMocks')]
          export function isWin32() {
            return state.win32 ?? realIsWin32()
          }
        `,
      }
    }
    if (url === 'mock:mcp-command-sanitize') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { resolveSanitizedExecutable as realResolve } from ${JSON.stringify(SANITIZE_URL)}
          const state = globalThis[Symbol.for('vowen.test.mcpCommandProcessMocks')]
          export function resolveSanitizedExecutable(command, options) {
            return state.resolveOverride
              ? state.resolveOverride(command, options)
              : realResolve(command, options)
          }
        `,
      }
    }
    if (url === 'mock:mcp-command-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawn as realSpawn } from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.mcpCommandProcessMocks')]
          export function spawn(command, args, options) {
            return state.spawnOverride
              ? state.spawnOverride(command, args, options)
              : realSpawn(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { runBoundedMcpCommand } =
  await import('../../../../.vowen/scripts/mcp/command-process.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test.beforeEach(() => {
  mockState.abortSignal = undefined
  mockState.resolveOverride = undefined
  mockState.spawnOverride = undefined
  mockState.win32 = undefined
})

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createFakeChild(pid: number | null = 42_424): FakeChildProcess {
  const emitter = new EventEmitter() as FakeChildProcess
  emitter.pid = pid ?? undefined
  emitter.exitCode = null
  emitter.signalCode = null
  emitter.stdout = new PassThrough()
  emitter.stderr = new PassThrough()
  emitter.kill = () => true
  emitter.unref = () => {}
  return emitter
}

test('runBoundedMcpCommand executes a real process, strips ANSI output, and returns exit code', async t => {
  const dir = createTempDir(t)
  const result = await runBoundedMcpCommand(
    process.execPath,
    [
      '-e',
      'process.stdout.write("\\u001b[32mhello\\u001b[0m"); process.stderr.write("\\u001b[31mwarn\\u001b[0m"); process.exit(3)',
    ],
    {
      cwd: dir,
      maxBuffer: 1024,
      timeout: 5000,
    },
  )
  assert.deepEqual(result, {
    code: 3,
    stdout: 'hello',
    stderr: 'warn',
  })
})

test('runBoundedMcpCommand resolves non-absolute commands and rejects unavailable executables or pre-aborted signals', async t => {
  const dir = createTempDir(t)
  const preAborted = new AbortController()
  preAborted.abort(new Error('already aborted'))
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, ['-e', ''], {
        cwd: dir,
        maxBuffer: 1024,
        signal: preAborted.signal,
        timeout: 1000,
      }),
    /already aborted/u,
  )

  mockState.resolveOverride = () => ({
    binPath: undefined,
    env: {},
    searchPath: '',
    trusted: true,
    unsafeEntries: [],
  })
  await assert.rejects(
    () =>
      runBoundedMcpCommand('missing-mcp-cmd', [], {
        cwd: dir,
        env: {},
        maxBuffer: 1024,
        timeout: 1000,
      }),
    /MCP command executable is unavailable\./u,
  )

  mockState.resolveOverride = (_cmd, opts) => ({
    binPath: process.execPath,
    env: (opts?.['env'] as NodeJS.ProcessEnv | undefined) ?? {},
    searchPath: path.dirname(process.execPath),
    trusted: true,
    unsafeEntries: [],
  })
  const ok = await runBoundedMcpCommand(
    'node',
    ['-e', 'process.stdout.write("ok")'],
    {
      cwd: dir,
      env: { CUSTOM_ENV: '1' },
      maxBuffer: 1024,
      timeout: 5000,
    },
  )
  assert.deepEqual(ok, { code: 0, stdout: 'ok', stderr: '' })
})

test('runBoundedMcpCommand enforces maxBuffer across stdout/stderr and ignores extra chunks after limit', async t => {
  const dir = createTempDir(t)
  const child = createFakeChild()
  mockState.spawnOverride = () => child
  let alive = true
  t.mock.method(process, 'kill', (pid: number, sig: NodeJS.Signals | 0) => {
    assert.equal(pid, -42_424)
    if (sig === 'SIGTERM') {
      alive = false
      queueMicrotask(() => {
        child.exitCode = 0
        child.emit('close', 0)
      })
      return true
    }
    if (sig === 0 && !alive) {
      const err = new Error('no such process') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    }
    return true
  })

  const promise = runBoundedMcpCommand(process.execPath, [], {
    cwd: dir,
    maxBuffer: 5,
    timeout: 5000,
  })
  child.stdout.emit('data', Buffer.from('abc'))
  child.stderr.emit('data', Buffer.from('defg'))
  child.stdout.emit('data', Buffer.from('ignored'))

  await assert.rejects(
    () => promise,
    /MCP command exceeded its output limit\./u,
  )
})

test('runBoundedMcpCommand handles timeouts including SIGTERM fallback to SIGKILL', async t => {
  const dir = createTempDir(t)
  const child = createFakeChild(55_555)
  mockState.spawnOverride = () => child
  const signals: Array<NodeJS.Signals | 0> = []
  let alive = true
  t.mock.method(process, 'kill', (pid: number, sig: NodeJS.Signals | 0) => {
    assert.equal(pid, -55_555)
    signals.push(sig)
    if (sig === 'SIGKILL') {
      alive = false
      queueMicrotask(() => {
        child.signalCode = 'SIGKILL'
        child.emit('close', null)
      })
      return true
    }
    if (sig === 0 && !alive) {
      const err = new Error('no such process') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    }
    return true
  })
  let fakeNow = 1000
  t.mock.method(Date, 'now', () => {
    fakeNow += 300
    return fakeNow
  })
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 10,
      }),
    /MCP command timed out\./u,
  )
  assert.ok(signals.includes('SIGTERM'))
  assert.ok(signals.includes('SIGKILL'))
})

test('runBoundedMcpCommand handles child error, null close code, and post-close timeout race', async t => {
  const dir = createTempDir(t)

  // Child emits 'error'
  mockState.spawnOverride = () => {
    const child = createFakeChild(null)
    queueMicrotask(() => child.emit('error', new Error('spawn failed')))
    return child
  }
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 1000,
      }),
    /spawn failed/u,
  )

  // Child closes with code === null without timeout/outputError/abort
  mockState.spawnOverride = () => {
    const child = createFakeChild()
    queueMicrotask(() => child.emit('close', null))
    return child
  }
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 1000,
      }),
    /MCP command was terminated\./u,
  )

  // Timeout fires while child still exits with code 0 (covers line 159-160)
  const raceChild = createFakeChild()
  mockState.spawnOverride = () => raceChild
  let raceAlive = true
  t.mock.method(process, 'kill', (_pid: number, sig: NodeJS.Signals | 0) => {
    if (sig === 'SIGTERM') {
      raceAlive = false
      queueMicrotask(() => raceChild.emit('close', 0))
      return true
    }
    if (sig === 0 && !raceAlive) {
      const err = new Error('no such process') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    }
    return true
  })
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 5,
      }),
    /MCP command timed out\./u,
  )
})

test('runBoundedMcpCommand handles abort during spawn, abort while running, and ESRCH on kill', async t => {
  const dir = createTempDir(t)

  // Abort synchronously during spawn (hits `if (signal.aborted)` at line 153)
  // and child exits with code 0 (hits `signal.throwIfAborted()` at line 158)
  const syncAbort = new AbortController()
  const syncChild = createFakeChild(null)
  mockState.spawnOverride = () => {
    syncAbort.abort(new Error('aborted during spawn'))
    queueMicrotask(() => syncChild.emit('close', 0))
    return syncChild
  }
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        signal: syncAbort.signal,
        timeout: 1000,
      }),
    /aborted during spawn/u,
  )

  // Abort while running + ESRCH during signalChild + close with code null (line 164)
  const runtimeAbort = new AbortController()
  const globalAbort = new AbortController()
  mockState.abortSignal = globalAbort.signal
  const runningChild = createFakeChild(77_777)
  mockState.spawnOverride = () => runningChild
  t.mock.method(process, 'kill', () => {
    queueMicrotask(() => runningChild.emit('close', null))
    const err = new Error('no such process') as NodeJS.ErrnoException
    err.code = 'ESRCH'
    throw err
  })

  const runningPromise = runBoundedMcpCommand(process.execPath, [], {
    cwd: dir,
    maxBuffer: 1024,
    signal: runtimeAbort.signal,
    timeout: 5000,
  })
  runtimeAbort.abort(new Error('aborted mid-flight'))
  await assert.rejects(() => runningPromise, /aborted mid-flight/u)
})

test('runBoundedMcpCommand handles win32 process signaling and cleanup failure errors', async t => {
  const dir = createTempDir(t)
  mockState.win32 = true

  // win32 kill path when child is alive then exits
  const winChild = createFakeChild(88_888)
  let killCalls = 0
  winChild.kill = sig => {
    killCalls += 1
    if (sig === 'SIGTERM') {
      winChild.exitCode = 0
      queueMicrotask(() => winChild.emit('close', 0))
      return true
    }
    return false
  }
  mockState.spawnOverride = () => winChild
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 10,
      }),
    /MCP command timed out\./u,
  )
  assert.ok(killCalls >= 1)

  // win32 child already exited before signalChild runs
  const exitedWinChild = createFakeChild(88_889)
  exitedWinChild.exitCode = 1
  mockState.spawnOverride = () => {
    setTimeout(() => exitedWinChild.emit('close', 1), 25)
    return exitedWinChild
  }
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 10,
      }),
    /MCP command timed out\./u,
  )

  // Non-ESRCH error in signalChild triggers startCleanup catch -> destroy streams & fail
  mockState.win32 = false
  const epermChild = createFakeChild(99_991)
  mockState.spawnOverride = () => epermChild
  t.mock.method(process, 'kill', () => {
    const err = new Error('operation not permitted') as NodeJS.ErrnoException
    err.code = 'EPERM'
    throw err
  })
  await assert.rejects(
    () =>
      runBoundedMcpCommand(process.execPath, [], {
        cwd: dir,
        maxBuffer: 1024,
        timeout: 10,
      }),
    /operation not permitted/u,
  )

  // Process refuses both SIGTERM and SIGKILL past deadline -> cleanup failed
  const immortalChild = createFakeChild(99_992)
  mockState.spawnOverride = () => immortalChild
  t.mock.method(process, 'kill', () => true)
  let fakeNow = 1000
  t.mock.method(Date, 'now', () => {
    fakeNow += 300
    return fakeNow
  })
  const controller = new AbortController()
  const cleanupFailPromise = runBoundedMcpCommand(process.execPath, [], {
    cwd: dir,
    maxBuffer: 1024,
    signal: controller.signal,
    timeout: 5000,
  })
  controller.abort(new Error('abort immortal'))
  await assert.rejects(
    () => cleanupFailPromise,
    /MCP command process cleanup failed\./u,
  )
})
