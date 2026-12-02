import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  HostMemoryEvaluation,
  HostMemorySnapshot,
} from '../../../../../../.vowen/scripts/process/memory/host.mts'
import { GIB } from '../../../../../../.vowen/scripts/process/memory/host.mts'

const MOCK_KEY = Symbol.for('vowen.test.heavyAdmissionMocks')

interface AdmissionFsMockState {
  renameSync?: ((oldPath: string, newPath: string) => void) | undefined
  rmdirSync?: ((dirPath: string) => void) | undefined
  unlinkSync?: ((filePath: string) => void) | undefined
}

const mockState: AdmissionFsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:fs' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/process/job/heavy/admission.mts',
      )
    ) {
      return { shortCircuit: true, url: 'virtual:admission-node-fs' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:admission-node-fs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realFs from 'node:fs'
          export * from 'node:fs'
          const key = Symbol.for('vowen.test.heavyAdmissionMocks')
          export function renameSync(oldPath, newPath) {
            const fn = globalThis[key]?.renameSync ?? realFs.renameSync
            return fn(oldPath, newPath)
          }
          export function rmdirSync(dirPath) {
            const fn = globalThis[key]?.rmdirSync ?? realFs.rmdirSync
            return fn(dirPath)
          }
          export function unlinkSync(filePath) {
            const fn = globalThis[key]?.unlinkSync ?? realFs.unlinkSync
            return fn(filePath)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  HEAVY_JOB_BUSY_EXIT_CODE,
  HEAVY_JOB_OWNER_ENV,
  HeavyJobBusy,
  HeavyJobHostMemory,
  acquireHeavyJob,
  assertHostMemory,
  hasHeavyJobAdmission,
  heavyJobDirectory,
  startHeavyJobMemoryWatch,
  startHostMemoryWatch,
  withHeavyJob,
} =
  await import('../../../../../../.vowen/scripts/process/job/heavy/admission.mts')

test.after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-heavy-admission-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function memorySnapshot(
  overrides: Partial<HostMemorySnapshot> = {},
): HostMemorySnapshot {
  return {
    headroomSource: 'available',
    usableHeadroomBytes: 8 * GIB,
    occupiedSwapBytes: 0,
    physicalMemoryBytes: 16 * GIB,
    platform: 'darwin',
    pressure: 'normal',
    sampledAt: 1,
    sensors: [{ name: 'memory', status: 'ok' }],
    ...overrides,
  }
}

function makeConfig(
  dir: string,
  overrides: Record<string, unknown> = {},
): {
  job: string
  directory: string
  root: string
  ci: boolean
  pid: number
  env: NodeJS.ProcessEnv
  activePids: () => ReadonlySet<number>
  processes: () => Promise<Array<{ pid: number; ppid: number }>>
  hostSample: () => HostMemorySnapshot
  register: () => void
  unregister: () => void
} {
  return {
    job: 'test',
    directory: path.join(dir, 'heavy-job'),
    root: dir,
    ci: false,
    pid: 5000,
    env: {},
    activePids: () => new Set<number>(),
    processes: async () => [{ pid: 5000, ppid: 1 }],
    hostSample: () => memorySnapshot(),
    register: () => {},
    unregister: () => {},
    ...overrides,
  }
}

test('heavyJobDirectory resolves under os.homedir()', () => {
  assert.equal(
    heavyJobDirectory(),
    path.join(os.homedir(), '.vowen', '_runtime', 'heavy-job'),
  )
})

test('HeavyJobBusy and HeavyJobHostMemory set exit code 75 and descriptive messages', () => {
  const busy = new HeavyJobBusy({
    pid: 123,
    token: 'a'.repeat(32),
    job: 'build',
    root: '/tmp/repo',
  })
  assert.equal(busy.exitCode, HEAVY_JOB_BUSY_EXIT_CODE)
  assert.match(busy.message, /build \(pid 123\) at \/tmp\/repo/)

  const memErr = new HeavyJobHostMemory(
    { metric: 'pressure', state: 'blocked' },
    memorySnapshot({ pressure: 'critical' }),
  )
  assert.equal(memErr.exitCode, HEAVY_JOB_BUSY_EXIT_CODE)
  assert.match(memErr.message, /during host pressure/)
})

test('assertHostMemory admits safe host headroom and rejects unavailable or insufficient memory', () => {
  const safe = memorySnapshot()
  assert.equal(
    assertHostMemory({ job: 'coverage', hostSample: () => safe }),
    safe,
  )

  assert.throws(
    () =>
      assertHostMemory({
        job: 'coverage',
        hostSample: () => memorySnapshot({ usableHeadroomBytes: GIB }),
      }),
    /insufficient host headroom/,
  )
  assert.throws(
    () =>
      assertHostMemory({
        job: 'coverage',
        hostSample: () => memorySnapshot({ pressure: 'critical' }),
      }),
    /during host pressure/,
  )
  assert.throws(
    () =>
      assertHostMemory({
        job: 'coverage',
        hostSample: () =>
          memorySnapshot({
            usableHeadroomBytes: undefined,
            pressure: 'unknown',
          }),
      }),
    /without valid host telemetry/,
  )
})

test('startHostMemoryWatch stops the monitor cleanly and only once', () => {
  const timer = {} as NodeJS.Timeout
  let clearCount = 0
  let clearedWith: unknown
  const watch = startHostMemoryWatch({
    initialSnapshot: memorySnapshot(),
    sample: () => memorySnapshot(),
    setInterval: () => timer,
    clearInterval: handle => {
      clearCount += 1
      clearedWith = handle
    },
  })
  watch.stop()
  watch.stop()
  assert.equal(clearCount, 1)
  assert.equal(clearedWith, timer)
})

test('startHostMemoryWatch handles default timers, unref, clamped intervals, unchanged status, and default onBlocked', t => {
  const realTimerWatch = startHostMemoryWatch({
    initialSnapshot: memorySnapshot(),
    sample: () => memorySnapshot(),
    intervalMs: 10,
  })
  realTimerWatch.stop()

  let tick: (() => void) | undefined
  const sampleCalls: Array<{
    evaluation: HostMemoryEvaluation
    snapshot: HostMemorySnapshot
  }> = []
  const errorLogs: string[] = []
  const killCalls: Array<[number, string | number | undefined]> = []

  t.mock.method(console, 'error', (msg: string) => {
    errorLogs.push(msg)
  })
  t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
    killCalls.push([pid, sig])
    return true
  })

  const samples = [
    memorySnapshot({ usableHeadroomBytes: 8 * GIB }),
    memorySnapshot({ usableHeadroomBytes: 7 * GIB }),
    memorySnapshot({ pressure: 'critical' }),
  ]
  let idx = -1
  let receivedDelay = 0
  let clearedTimer: unknown

  const watch = startHostMemoryWatch({
    initialSnapshot: samples[0]!,
    sample: () => {
      idx += 1
      return samples[Math.min(idx, samples.length - 1)]!
    },
    intervalMs: 250,
    setInterval: (cb, ms) => {
      tick = cb
      receivedDelay = ms
      return 42
    },
    clearInterval: handle => {
      clearedTimer = handle
    },
    onSample: (evaluation, snapshot) => {
      sampleCalls.push({ evaluation, snapshot })
    },
  })

  assert.equal(receivedDelay, 1000)
  assert.equal(sampleCalls.length, 1)

  // First tick: identical status -> onSample not called again
  tick!()
  assert.equal(sampleCalls.length, 1)

  // Second tick: headroom changed while still safe -> onSample called
  tick!()
  assert.equal(sampleCalls.length, 2)

  // Third tick: critical pressure -> triggers default onBlocked
  tick!()
  assert.equal(clearedTimer, 42)
  assert.equal(errorLogs.length, 1)
  assert.match(errorLogs[0]!, /Coverage stopped under host pressure/)
  assert.deepEqual(killCalls, [[process.pid, 'SIGTERM']])

  // Fourth tick after already stopped -> early return without sampling
  const prevIdx = idx
  tick!()
  assert.equal(idx, prevIdx)

  watch.stop()
})

test('startHeavyJobMemoryWatch signals only coverage jobs and preserves swap as non-blocking context', () => {
  const timer = {} as NodeJS.Timeout
  let setIntervalCount = 0
  const cleared: unknown[] = []
  let blockedCount = 0
  const resourceWatch = {
    setInterval: () => {
      setIntervalCount += 1
      return timer
    },
    clearInterval: (handle: unknown) => {
      cleared.push(handle)
    },
    onBlocked: () => {
      blockedCount += 1
    },
  }
  const snapshot = memorySnapshot({ occupiedSwapBytes: 12 * GIB })

  assert.equal(
    startHeavyJobMemoryWatch({ job: 'test', resourceWatch }, snapshot),
    undefined,
  )
  assert.equal(setIntervalCount, 0)

  const coverageWatch = startHeavyJobMemoryWatch(
    { job: 'coverage', resourceWatch },
    snapshot,
  )
  assert.ok(coverageWatch)
  assert.equal(setIntervalCount, 1)
  coverageWatch.stop()
  assert.deepEqual(cleared, [timer])
  assert.equal(blockedCount, 0)
})

test('startHostMemoryWatch aborts coverage when a periodic sample finds pressure or low headroom', () => {
  let tick: (() => void) | undefined
  const timer = {} as NodeJS.Timeout
  const cleared: unknown[] = []
  const blockedCalls: Array<[HostMemoryEvaluation, HostMemorySnapshot]> = []
  const snapshots = [memorySnapshot(), memorySnapshot({ pressure: 'critical' })]
  let sampleIndex = 0
  let sampleCalls = 0
  let lastSample: HostMemorySnapshot | undefined

  const watch = startHostMemoryWatch({
    initialSnapshot: snapshots[0]!,
    sample: () => {
      sampleCalls += 1
      lastSample = snapshots[Math.min(++sampleIndex, snapshots.length - 1)]!
      return lastSample
    },
    setInterval: callback => {
      tick = callback
      return timer
    },
    clearInterval: handle => {
      cleared.push(handle)
    },
    onBlocked: (evaluation, snapshot) => {
      blockedCalls.push([evaluation, snapshot])
    },
  })

  tick!()
  assert.equal(sampleCalls, 1)
  assert.equal(lastSample, snapshots[1])
  assert.equal(blockedCalls.length, 1)
  assert.deepEqual(blockedCalls[0], [
    { metric: 'pressure', state: 'blocked' },
    snapshots[1],
  ])
  assert.deepEqual(cleared, [timer])
  watch.stop()
  assert.equal(cleared.length, 1)
})

test('startHostMemoryWatch fails closed if a host sample throws', () => {
  let tick: (() => void) | undefined
  const blockedCalls: Array<[HostMemoryEvaluation, HostMemorySnapshot]> = []
  const watch = startHostMemoryWatch({
    initialSnapshot: memorySnapshot(),
    sample: () => {
      throw new Error('host sensor failed')
    },
    setInterval: callback => {
      tick = callback
      return {} as NodeJS.Timeout
    },
    clearInterval: () => {},
    onBlocked: (evaluation, snapshot) => {
      blockedCalls.push([evaluation, snapshot])
    },
  })
  tick!()
  assert.equal(blockedCalls.length, 1)
  assert.deepEqual(blockedCalls[0]?.[0], {
    metric: 'telemetry',
    state: 'unknown',
  })
  assert.equal(blockedCalls[0]?.[1].pressure, 'unknown')
  assert.equal(blockedCalls[0]?.[1].platform, 'darwin')
  watch.stop()
})

test('acquireHeavyJob skips admission when CI is active via config or process.env', async t => {
  const dir = makeTempDir(t)
  const cfgLease = await acquireHeavyJob({
    job: 'test',
    directory: path.join(dir, 'ci-cfg'),
    ci: true,
  })
  assert.equal(cfgLease.owned, false)
  cfgLease.release()

  const prevCI = process.env.CI
  t.after(() => {
    if (prevCI === undefined) {
      delete process.env.CI
    } else {
      process.env.CI = prevCI
    }
  })

  process.env.CI = '1'
  const envLease = await acquireHeavyJob({
    job: 'test',
    directory: path.join(dir, 'ci-env'),
  })
  assert.equal(envLease.owned, false)
  envLease.release()

  process.env.CI = 'true'
  const runResult = await withHeavyJob({
    job: 'test',
    directory: path.join(dir, 'ci-with'),
    run: async () => 'ci-ok',
  })
  assert.equal(runResult, 'ci-ok')
})

test('acquireHeavyJob acquires, restores previous env token or leaves modified token, and is idempotent on release', async t => {
  const dir = makeTempDir(t)
  const env: NodeJS.ProcessEnv = { [HEAVY_JOB_OWNER_ENV]: 'old-token' }
  const lease = await acquireHeavyJob(
    makeConfig(dir, {
      env,
      alive: () => true,
    }),
  )
  assert.equal(lease.owned, true)
  const token = env[HEAVY_JOB_OWNER_ENV]
  assert.ok(token && token !== 'old-token')

  lease.release()
  lease.release()
  assert.equal(env[HEAVY_JOB_OWNER_ENV], 'old-token')

  // When env token is altered externally before release, release does not clobber it
  const env2: NodeJS.ProcessEnv = {}
  const lease2 = await acquireHeavyJob(
    makeConfig(dir, {
      env: env2,
      alive: () => true,
    }),
  )
  env2[HEAVY_JOB_OWNER_ENV] = 'external-override'
  lease2.release()
  assert.equal(env2[HEAVY_JOB_OWNER_ENV], 'external-override')
})

test('acquireHeavyJob steals stale owner, rejects live non-ancestor owner, and allows nested ancestor join', async t => {
  const dir = makeTempDir(t)
  const admissionDir = path.join(dir, 'heavy-job')
  const staleToken = 'a'.repeat(32)
  mkdirSync(admissionDir, { recursive: true })
  writeFileSync(
    path.join(admissionDir, staleToken),
    JSON.stringify({
      pid: 4100,
      token: staleToken,
      job: 'stale',
      root: dir,
    }),
  )

  // Stale owner (alive -> false) is removed and re-acquired
  const env: NodeJS.ProcessEnv = {}
  const lease = await acquireHeavyJob(
    makeConfig(dir, {
      env,
      pid: 5000,
      alive: (pid: number) => pid === 5000,
      processes: async () => [{ pid: 5000, ppid: 1 }],
    }),
  )
  assert.equal(lease.owned, true)
  const parentToken = env[HEAVY_JOB_OWNER_ENV]!

  // Unrelated live process without matching ancestor token is rejected
  await assert.rejects(
    () =>
      acquireHeavyJob(
        makeConfig(dir, {
          env: {},
          pid: 6000,
          alive: () => true,
          processes: async () => [
            { pid: 5000, ppid: 1 },
            { pid: 6000, ppid: 1 },
          ],
        }),
      ),
    error =>
      error instanceof HeavyJobBusy &&
      error.exitCode === HEAVY_JOB_BUSY_EXIT_CODE,
  )

  // Matching token in env, but not an ancestor in process tree -> rejected
  await assert.rejects(
    () =>
      acquireHeavyJob(
        makeConfig(dir, {
          env: { [HEAVY_JOB_OWNER_ENV]: parentToken },
          pid: 6001,
          alive: () => true,
          processes: async () => [
            { pid: 5000, ppid: 1 },
            { pid: 6001, ppid: 1 },
          ],
        }),
      ),
    HeavyJobBusy,
  )

  // Valid descendant joins existing owner with owned: false and leaves dir non-empty on release
  const childEnv: NodeJS.ProcessEnv = { [HEAVY_JOB_OWNER_ENV]: parentToken }
  const childLease = await acquireHeavyJob(
    makeConfig(dir, {
      env: childEnv,
      pid: 5001,
      alive: () => true,
      processes: async () => [
        { pid: 5000, ppid: 1 },
        { pid: 5001, ppid: 5000 },
      ],
    }),
  )
  assert.equal(childLease.owned, false)
  childLease.release()
  assert.equal(childEnv[HEAVY_JOB_OWNER_ENV], parentToken)

  // Release parent cleans up directory
  lease.release()
})

test('acquireHeavyJob rejects active peer run from activePids and cleans up published owner', async t => {
  const dir = makeTempDir(t)
  await assert.rejects(
    () =>
      acquireHeavyJob(
        makeConfig(dir, {
          pid: 5000,
          activePids: () => new Set([5000, 7777]),
          processes: async () => [
            { pid: 5000, ppid: 1 },
            { pid: 7777, ppid: 1 },
          ],
        }),
      ),
    error =>
      error instanceof HeavyJobBusy &&
      error.message.includes('coverage or build'),
  )

  // Ancestor in activePids is allowed
  const lease = await acquireHeavyJob(
    makeConfig(dir, {
      pid: 5001,
      activePids: () => new Set([5000, 5001]),
      processes: async () => [
        { pid: 5000, ppid: 1 },
        { pid: 5001, ppid: 5000 },
      ],
    }),
  )
  assert.equal(lease.owned, true)
  lease.release()
})

test('acquireHeavyJob validates owner directory shape, bounded owner files, and nested directory swaps', async t => {
  const dir = makeTempDir(t)
  const admissionDir = path.join(dir, 'heavy-job')

  // Non-directory admission path (simulate EEXIST on rename so readOwners checks lstatSync)
  writeFileSync(admissionDir, 'not-a-dir')
  mockState.renameSync = () => {
    const err = new Error('EEXIST') as NodeJS.ErrnoException
    err.code = 'EEXIST'
    throw err
  }
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /Heavy job admission path is not a directory/,
  )
  mockState.renameSync = undefined
  rmSync(admissionDir, { force: true })

  // Empty directory (simulate EEXIST/EPERM on rename so readOwners inspects empty dir)
  mkdirSync(admissionDir)
  mockState.renameSync = () => {
    const err = new Error('EEXIST') as NodeJS.ErrnoException
    err.code = 'EEXIST'
    throw err
  }
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /ownership is unverified/,
  )
  mockState.renameSync = undefined

  // Too many participants (> 1024)
  for (let i = 0; i < 1025; i += 1) {
    writeFileSync(path.join(admissionDir, `entry-${i}`), '')
  }
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /ownership is unverified/,
  )
  rmSync(admissionDir, { recursive: true, force: true })

  // Owner entry is a subdirectory (not a file)
  mkdirSync(path.join(admissionDir, 'a'.repeat(32)), { recursive: true })
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /not a bounded regular file/,
  )
  rmSync(admissionDir, { recursive: true, force: true })

  // Oversized owner file (> 16 KiB)
  mkdirSync(admissionDir, { recursive: true })
  const oversizedToken = 'b'.repeat(32)
  writeFileSync(
    path.join(admissionDir, oversizedToken),
    'x'.repeat(16 * 1024 + 1),
  )
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /not a bounded regular file/,
  )
  rmSync(admissionDir, { recursive: true, force: true })

  // Mismatched token / invalid owner payload
  mkdirSync(admissionDir, { recursive: true })
  writeFileSync(
    path.join(admissionDir, 'c'.repeat(32)),
    JSON.stringify({
      pid: 5000,
      token: 'd'.repeat(32),
      job: 'test',
      root: dir,
    }),
  )
  await assert.rejects(
    () => acquireHeavyJob(makeConfig(dir)),
    /ownership is invalid/,
  )
  rmSync(admissionDir, { recursive: true, force: true })

  // Directory swapped during nested admission check
  mkdirSync(admissionDir, { recursive: true })
  const parentToken = 'e'.repeat(32)
  writeFileSync(
    path.join(admissionDir, parentToken),
    JSON.stringify({
      pid: 5000,
      token: parentToken,
      job: 'parent',
      root: dir,
    }),
  )
  await assert.rejects(
    () =>
      acquireHeavyJob(
        makeConfig(dir, {
          env: { [HEAVY_JOB_OWNER_ENV]: parentToken },
          pid: 5001,
          alive: () => true,
          processes: async () => {
            renameSync(admissionDir, path.join(dir, 'heavy-job-old'))
            mkdirSync(admissionDir, { recursive: true })
            return [
              { pid: 5000, ppid: 1 },
              { pid: 5001, ppid: 5000 },
            ]
          },
        }),
      ),
    /ownership changed during nested admission/,
  )
})

test('acquireHeavyJob handles fs error paths and acquisition races', async t => {
  const dir = makeTempDir(t)
  const admissionDir = path.join(dir, 'heavy-job')

  // publishOwner rethrows unexpected renameSync errors
  mockState.renameSync = () => {
    const err = new Error('EXDEV') as NodeJS.ErrnoException
    err.code = 'EXDEV'
    throw err
  }
  await assert.rejects(() => acquireHeavyJob(makeConfig(dir)), {
    code: 'EXDEV',
  })
  mockState.renameSync = undefined

  // removeOwner rethrows unexpected unlinkSync errors
  mockState.unlinkSync = () => {
    const err = new Error('EACCES') as NodeJS.ErrnoException
    err.code = 'EACCES'
    throw err
  }
  await assert.rejects(
    async () => {
      const lease = await acquireHeavyJob(makeConfig(dir))
      lease.release()
    },
    { code: 'EACCES' },
  )
  mockState.unlinkSync = undefined
  rmSync(admissionDir, { recursive: true, force: true })

  // removeOwner rethrows unexpected rmdirSync errors
  mockState.rmdirSync = () => {
    const err = new Error('EIO') as NodeJS.ErrnoException
    err.code = 'EIO'
    throw err
  }
  await assert.rejects(
    async () => {
      const lease = await acquireHeavyJob(makeConfig(dir))
      lease.release()
    },
    { code: 'EIO' },
  )
  mockState.rmdirSync = undefined
  rmSync(admissionDir, { recursive: true, force: true })

  // Exhausting both publish attempts when stale directory keeps reappearing
  const staleToken = 'f'.repeat(32)
  const writeStale = (): void => {
    mkdirSync(admissionDir, { recursive: true })
    writeFileSync(
      path.join(admissionDir, staleToken),
      JSON.stringify({
        pid: 4200,
        token: staleToken,
        job: 'stale',
        root: dir,
      }),
    )
  }
  let renameAttempts = 0
  mockState.renameSync = () => {
    renameAttempts += 1
    writeStale()
    const err = new Error('EEXIST') as NodeJS.ErrnoException
    err.code = 'EEXIST'
    throw err
  }
  t.after(() => {
    mockState.renameSync = undefined
  })
  await assert.rejects(
    () =>
      acquireHeavyJob(
        makeConfig(dir, {
          alive: () => false,
        }),
      ),
    /Heavy job admission changed during acquisition/,
  )
  assert.equal(renameAttempts, 2)
})

test('withHeavyJob executes with AsyncLocalStorage scope, nested runs, pending drain, concurrency guard, and signals', async t => {
  const dir = makeTempDir(t)
  const prevCI = process.env.CI
  delete process.env.CI
  t.after(() => {
    if (prevCI === undefined) {
      delete process.env.CI
    } else {
      process.env.CI = prevCI
    }
  })

  assert.equal(hasHeavyJobAdmission(), false)

  let deferredResolve: (() => void) | undefined
  const deferredDone = new Promise<void>(resolve => {
    deferredResolve = resolve
  })
  let outerEnteredResolve: (() => void) | undefined
  const outerEntered = new Promise<void>(resolve => {
    outerEnteredResolve = resolve
  })
  let allowOuterExitResolve: (() => void) | undefined
  const allowOuterExit = new Promise<void>(resolve => {
    allowOuterExitResolve = resolve
  })
  let backgroundNestedFinished = false

  const outerPromise = withHeavyJob({
    ...makeConfig(dir, { job: 'coverage' }),
    run: async () => {
      assert.equal(hasHeavyJobAdmission(), true)

      const nestedValue = await withHeavyJob({
        ...makeConfig(dir),
        run: async () => 42,
      })
      assert.equal(nestedValue, 42)

      // Launch a nested run that settles after the outer run callback returns
      const pendingNested = withHeavyJob({
        ...makeConfig(dir),
        run: async () => {
          await deferredDone
          backgroundNestedFinished = true
        },
      })
      setTimeout(() => deferredResolve?.(), 20)
      void pendingNested

      outerEnteredResolve?.()
      await allowOuterExit
      return 'done'
    },
  })

  await outerEntered
  // Concurrent un-scoped invocation outside AsyncLocalStorage rejects while runtimeActive is true
  await assert.rejects(
    () =>
      withHeavyJob({
        ...makeConfig(dir),
        run: async () => {},
      }),
    error =>
      error instanceof HeavyJobBusy &&
      error.message.includes('another invocation in this process'),
  )
  allowOuterExitResolve?.()

  const result = await outerPromise
  assert.equal(result, 'done')
  assert.equal(backgroundNestedFinished, true)
  assert.equal(hasHeavyJobAdmission(), false)

  // Verify SIGINT and SIGTERM handlers forward signal on exit without killing test process
  const signalsSent: Array<[number, string | number | undefined]> = []
  t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
    signalsSent.push([pid, sig])
    return true
  })

  await withHeavyJob({
    ...makeConfig(dir),
    run: async () => {
      process.emit('SIGINT', 'SIGINT')
      process.emit('SIGTERM', 'SIGTERM')
    },
  })
  assert.deepEqual(signalsSent, [[process.pid, 'SIGTERM']])
})
