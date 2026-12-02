import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'

interface CommandMockState {
  spawnOverride:
    | ((
        command: string,
        args: string[],
        options: Record<string, unknown>,
      ) => EventEmitter)
    | undefined
  spawnSyncOverride:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => { error?: Error | undefined })
    | undefined
  teardownAbortCallbacks: Array<() => void>
  captureTeardown: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.coverCommandMocks')

const mockState: CommandMockState = {
  spawnOverride: undefined,
  spawnSyncOverride: undefined,
  teardownAbortCallbacks: [],
  captureTeardown: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:command-child-process-builtin') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawn as realSpawn } from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.coverCommandMocks')]
          export function spawn(command, args, options) {
            if (state.spawnOverride) {
              return state.spawnOverride(command, args, options)
            }
            return realSpawn(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:command-child-process-helper') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawnSync as realSpawnSync } from ${JSON.stringify(
            new URL(
              '../../../../.vowen/scripts/process/child-process.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.coverCommandMocks')]
          export function spawnSync(command, args, options) {
            if (state.spawnSyncOverride) {
              return state.spawnSyncOverride(command, args, options)
            }
            return realSpawnSync(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:command-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { installChildTeardown as realInstall } from ${JSON.stringify(
            new URL(
              '../../../../.vowen/scripts/process/lifecycle.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.coverCommandMocks')]
          export function installChildTeardown(deps) {
            if (state.captureTeardown && deps?.abort) {
              state.teardownAbortCallbacks.push(deps.abort)
            }
            return realInstall(deps)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/command.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:command-child-process-builtin' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:command-child-process-helper' }
      }
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:command-lifecycle' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runCoverageCommand, terminateCoverageProcess } =
  await import('../../../../.vowen/scripts/cover/command.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.spawnOverride = undefined
  mockState.spawnSyncOverride = undefined
  mockState.teardownAbortCallbacks.length = 0
  mockState.captureTeardown = false
}

function createTempCwd(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cover-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createFakeChild(pid: number | undefined): EventEmitter & {
  pid: number | undefined
  stdout: PassThrough
  stderr: PassThrough
} {
  const child = new EventEmitter() as EventEmitter & {
    pid: number | undefined
    stdout: PassThrough
    stderr: PassThrough
  }
  child.pid = pid
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

test('terminateCoverageProcess handles pid <= 1, win32 taskkill, ESRCH, and non-ESRCH errors', t => {
  resetMocks()

  // pid <= 1 is a no-op
  terminateCoverageProcess(0)
  terminateCoverageProcess(1)
  terminateCoverageProcess(-42)

  // win32 success and error paths
  const calls: Array<{ command: string; args: readonly string[] }> = []
  mockState.spawnSyncOverride = (command, args) => {
    calls.push({ command, args })
    return {}
  }
  terminateCoverageProcess(1234, { platform: 'win32' })
  assert.deepEqual(calls, [
    { command: 'taskkill', args: ['/PID', '1234', '/T', '/F'] },
  ])

  mockState.spawnSyncOverride = () => ({
    error: new Error('taskkill missing'),
  })
  assert.throws(
    () => terminateCoverageProcess(1234, { platform: 'win32' }),
    /taskkill missing/,
  )
  resetMocks()

  // POSIX ESRCH is swallowed; other errors are rethrown
  t.mock.method(process, 'kill', () => {
    const err = new Error('no such process') as NodeJS.ErrnoException
    err.code = 'ESRCH'
    throw err
  })
  terminateCoverageProcess(999_999, { platform: 'linux' })

  t.mock.restoreAll()
  t.mock.method(process, 'kill', () => {
    const err = new Error('operation not permitted') as NodeJS.ErrnoException
    err.code = 'EPERM'
    throw err
  })
  assert.throws(
    () => terminateCoverageProcess(999_999, { platform: 'darwin' }),
    /operation not permitted/,
  )
})

test('runCoverageCommand rejects non-positive timeoutMs immediately', async t => {
  resetMocks()
  const cwd = createTempCwd(t)
  const result = await runCoverageCommand(process.execPath, ['-v'], {
    cwd,
    timeoutMs: 0,
  })
  assert.deepEqual(result, {
    exitCode: 1,
    stdout: '',
    stderr: '[cover] Coverage deadline exhausted.\n',
    timedOut: true,
  })
})

test('runCoverageCommand runs real child processes for success, failure, signal, error, and timeout', async t => {
  resetMocks()
  const cwd = createTempCwd(t)

  const ok = await runCoverageCommand(
    process.execPath,
    ['-e', "process.stdout.write('hello'); process.stderr.write('warn')"],
    { cwd },
  )
  assert.deepEqual(ok, {
    exitCode: 0,
    stdout: 'hello',
    stderr: 'warn',
  })

  const nonZero = await runCoverageCommand(
    process.execPath,
    ['-e', 'process.exit(3)'],
    { cwd },
  )
  assert.equal(nonZero.exitCode, 3)
  assert.equal(nonZero.timedOut, undefined)

  const signaled = await runCoverageCommand(
    process.execPath,
    ['-e', "process.kill(process.pid, 'SIGTERM')"],
    { cwd },
  )
  assert.equal(signaled.exitCode, 1)
  assert.equal(signaled.timedOut, undefined)
  assert.match(signaled.stderr, /Saw: SIGTERM; wanted a normal exit\./)

  const missingBin = await runCoverageCommand(
    path.join(cwd, 'missing-binary-for-test'),
    [],
    { cwd },
  )
  assert.equal(missingBin.exitCode, 1)
  assert.match(missingBin.stderr, /ENOENT/)

  const timedOut = await runCoverageCommand(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { cwd, timeoutMs: 40 },
  )
  assert.equal(timedOut.exitCode, 1)
  assert.equal(timedOut.timedOut, true)
  assert.match(timedOut.stderr, /Coverage deadline exceeded\./)
  assert.match(timedOut.stderr, /after the coverage deadline/)
})

test('runCoverageCommand handles teardown abort, drain timeout, duplicate close, and cleanup errors', async t => {
  resetMocks()
  const cwd = createTempCwd(t)

  // 1. Teardown abort callback with defined pid and undefined pid
  mockState.captureTeardown = true
  const killCalls: Array<{ pid: number; signal: string }> = []
  t.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      killCalls.push({ pid, signal: String(signal ?? '') })
      return true
    },
  )

  const childWithPid = createFakeChild(7777)
  mockState.spawnOverride = () => childWithPid
  const pendingWithPid = runCoverageCommand('fake', [], { cwd })
  assert.equal(mockState.teardownAbortCallbacks.length, 1)
  mockState.teardownAbortCallbacks[0]!()
  assert.deepEqual(killCalls, [{ pid: -7777, signal: 'SIGKILL' }])
  childWithPid.emit('close', 0, null)
  const resWithPid = await pendingWithPid
  assert.equal(resWithPid.exitCode, 0)

  mockState.teardownAbortCallbacks.length = 0
  const childWithoutPid = createFakeChild(undefined)
  mockState.spawnOverride = () => childWithoutPid
  const pendingWithoutPid = runCoverageCommand('fake', [], { cwd })
  mockState.teardownAbortCallbacks[0]!()
  assert.equal(killCalls.length, 1)
  childWithoutPid.emit('close', null, 'SIGKILL')
  const resWithoutPid = await pendingWithoutPid
  assert.equal(resWithoutPid.exitCode, 1)
  assert.match(resWithoutPid.stderr, /child PID unavailable/)

  // 2. Drain timer fires after timeout when child does not emit close, plus settled guard on late close
  resetMocks()
  const hangingChild = createFakeChild(undefined)
  let stdoutDestroyed = false
  let stderrDestroyed = false
  hangingChild.stdout.on('close', () => {
    stdoutDestroyed = true
  })
  hangingChild.stderr.on('close', () => {
    stderrDestroyed = true
  })
  mockState.spawnOverride = () => hangingChild
  const drained = await runCoverageCommand('fake', [], { cwd, timeoutMs: 10 })
  // Late close after drainTimer settled should be ignored cleanly
  hangingChild.emit('close', 0, 'SIGKILL')
  assert.equal(stdoutDestroyed, true)
  assert.equal(stderrDestroyed, true)
  assert.equal(drained.exitCode, 1)
  assert.equal(drained.timedOut, true)
  assert.match(drained.stderr, /child PID unavailable/)

  // 3. Cleanup error inside timeout handler is appended to stderr
  resetMocks()
  t.mock.restoreAll()
  t.mock.method(process, 'kill', () => {
    const err = new Error('cannot kill') as NodeJS.ErrnoException
    err.code = 'EPERM'
    throw err
  })
  const stubbornChild = createFakeChild(8888)
  mockState.spawnOverride = () => stubbornChild
  const cleanupPromise = runCoverageCommand('fake', [], { cwd, timeoutMs: 10 })
  setTimeout(() => {
    stubbornChild.emit('close', 0, null)
  }, 50)
  const cleanupResult = await cleanupPromise
  assert.equal(cleanupResult.exitCode, 1)
  assert.equal(cleanupResult.timedOut, true)
  assert.match(cleanupResult.stderr, /Coverage process cleanup failed:/)
})
