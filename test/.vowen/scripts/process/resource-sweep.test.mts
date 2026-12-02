import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  MAX_RESOURCE_CONSUMER_REPORT_COUNT,
  MAX_RESOURCE_PROBE_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
  MAX_RESOURCE_SWEEP_BUDGET_MS,
  MIN_RESOURCE_ORPHAN_AGE_MS,
  parseResourceProcessTable,
  parseResourceSweepArgs,
  runResourceSweep,
} from '../../../../.vowen/scripts/process/resource-sweep.mts'

import type {
  ResourceDescriptorProbe,
  ResourceInventory,
  ResourceProcess,
} from '../../../../.vowen/scripts/process/resource-types.mts'

const UID = 501
const START_ID = 'Mon Nov 20 00:00:00 2026'
const FFF_CMD = `${path.join(os.homedir(), '.vowen', '_vowen', 'rack', 'fff', '1.2.3', 'fff-mcp')} --stdio`
const CHROME_CMD = 'node /tmp/node_modules/chrome-devtools-mcp/build/main.js'
const FIXTURE_CMD =
  'node /tmp/vowen-cli-single-package/test/unit/core/firewall/child-fixture.mts'

const DISCONNECTED_PROBE: ResourceDescriptorProbe = {
  alternateTransportDisconnected: true,
  input: 'disconnected',
  openFileCount: 300,
  ok: true,
  outputDisconnected: true,
}

const CONNECTED_PROBE: ResourceDescriptorProbe = {
  alternateTransportDisconnected: false,
  input: 'connected',
  openFileCount: 12,
  ok: true,
  outputDisconnected: false,
}

function makeProcess(
  overrides: Partial<ResourceProcess> = {},
): ResourceProcess {
  return {
    ageMs: MIN_RESOURCE_ORPHAN_AGE_MS + 60_000,
    command: CHROME_CMD,
    cwd: '/tmp/unclaimed-cwd',
    pid: 1001,
    ppid: 1,
    rssKb: 4096,
    startId: START_ID,
    state: 'S',
    tty: '?',
    uid: UID,
    ...overrides,
  }
}

function makeInventory(
  overrides: Partial<ResourceInventory> = {},
): ResourceInventory {
  return {
    activeRuns: new Set(),
    activeRunsOk: true,
    claims: { ok: true, paths: [] },
    complete: true,
    descriptors: new Map(),
    errors: [],
    host: {
      platform: 'darwin',
      pressure: 'normal',
      sampledAt: 100,
      sensors: [],
    },
    processes: [],
    uid: UID,
    ...overrides,
  }
}

test('resource-sweep re-exports constants and process table parser', () => {
  assert.equal(MAX_RESOURCE_PROBE_COUNT, 48)
  assert.equal(MAX_RESOURCE_PROCESS_COUNT, 4096)
  assert.equal(MAX_RESOURCE_CONSUMER_REPORT_COUNT, 10)
  assert.equal(MAX_RESOURCE_SWEEP_BUDGET_MS, 60_000)
  assert.equal(MIN_RESOURCE_ORPHAN_AGE_MS, 30 * 60 * 1000)
  assert.equal(typeof parseResourceProcessTable, 'function')
})

test('parseResourceSweepArgs parses valid options and ignores --json and --', () => {
  assert.deepEqual(parseResourceSweepArgs(['--resources']), {
    budgetMs: 15_000,
    fix: true,
  })
  assert.deepEqual(
    parseResourceSweepArgs([
      '--resources',
      '--dry-run',
      '--budget-ms',
      '5000',
      '--json',
      '--',
    ]),
    {
      budgetMs: 5000,
      fix: false,
    },
  )
  assert.deepEqual(
    parseResourceSweepArgs(['--resources', '--budget-ms', '60000']),
    {
      budgetMs: 60_000,
      fix: true,
    },
  )
})

test('parseResourceSweepArgs rejects duplicate, missing, mixed, or invalid options', () => {
  assert.throws(
    () => parseResourceSweepArgs(['--resources', '--resources']),
    /Duplicate resource sweep option: --resources/,
  )
  assert.throws(
    () => parseResourceSweepArgs(['--resources', '--dry-run', '--dry-run']),
    /Duplicate resource sweep option: --dry-run/,
  )
  assert.throws(
    () => parseResourceSweepArgs(['--dry-run']),
    /Resource sweep requires --resources\./,
  )
  for (const mixed of [
    ['--resources', '--candidate', 'foo'],
    ['--resources', '--stale-days', '7'],
    ['--resources', '--target', 'bar'],
  ]) {
    assert.throws(
      () => parseResourceSweepArgs(mixed),
      /Resource sweep cannot mix resource and worktree options\./,
    )
  }
  for (const badBudget of ['0', '-1', '60001', '1.5', 'not-a-number']) {
    assert.throws(
      () => parseResourceSweepArgs(['--resources', `--budget-ms=${badBudget}`]),
      /Invalid resource sweep budget\. Supply milliseconds from 1 through 60000\./,
    )
  }
})

test('runResourceSweep dry-run classifies inventory and marks timeout when deadline elapsed', async () => {
  const proc = makeProcess({ pid: 2001 })
  const inventory = makeInventory({
    descriptors: new Map([[2001, DISCONNECTED_PROBE]]),
    processes: [proc],
  })

  let time = 1000
  const calls: Array<{ repoRoot: string; deadline: number | undefined }> = []
  const report = await runResourceSweep(
    { budgetMs: 500, fix: false, repoRoot: '/tmp/repo' },
    {
      now: () => {
        const current = time
        time += 600
        return current
      },
      readInventory: (repoRoot, options) => {
        calls.push({ repoRoot, deadline: options?.deadline })
        return inventory
      },
    },
  )

  assert.deepEqual(calls, [{ repoRoot: '/tmp/repo', deadline: 1500 }])
  assert.equal(report.timedOut, true)
  assert.equal(report.candidate.length, 1)
  assert.equal(report.signalled.length, 0)
  assert.equal(report.polls, undefined)
})

test('runResourceSweep aborts fix mode when inventory is incomplete or process table unavailable', async () => {
  const proc = makeProcess({ pid: 2010 })
  const signalled: Array<{ pid: number; signal: string }> = []

  let incompleteTime = 0
  const incompleteReport = await runResourceSweep(
    { budgetMs: 500, fix: true },
    {
      now: () => incompleteTime,
      readInventory: () =>
        makeInventory({
          complete: false,
          descriptors: new Map([[2010, DISCONNECTED_PROBE]]),
          processes: [proc],
        }),
      signal: (pid, sig) => signalled.push({ pid, signal: sig }),
      sleep: async ms => {
        incompleteTime += ms
      },
    },
  )
  assert.equal(incompleteReport.selected.length, 0)
  assert.equal(signalled.length, 0)

  const tableUnavailableReport = await runResourceSweep(
    { budgetMs: 5000, fix: true },
    {
      now: () => 0,
      readInventory: () =>
        makeInventory({
          complete: true,
          descriptors: new Map([[2010, DISCONNECTED_PROBE]]),
          errors: ['process table unavailable (exit status 1)'],
          processes: [proc],
        }),
      signal: (pid, sig) => signalled.push({ pid, signal: sig }),
    },
  )
  assert.equal(tableUnavailableReport.selected.length, 0)
  assert.equal(signalled.length, 0)
})

test('runResourceSweep sends SIGTERM and SIGKILL, skips SIGKILL for fff-mcp, and records signal errors', async () => {
  const chromeExited = makeProcess({ pid: 101, command: CHROME_CMD })
  const fixtureSurvivor = makeProcess({ pid: 102, command: FIXTURE_CMD })
  const fffSurvivor = makeProcess({ pid: 103, command: FFF_CMD })
  const termThrowsError = makeProcess({ pid: 104, command: CHROME_CMD })
  const termThrowsUnknown = makeProcess({ pid: 105, command: CHROME_CMD })
  const killThrowsError = makeProcess({ pid: 106, command: CHROME_CMD })
  const killThrowsUnknown = makeProcess({ pid: 107, command: CHROME_CMD })

  const allProcs = [
    chromeExited,
    fixtureSurvivor,
    fffSurvivor,
    termThrowsError,
    termThrowsUnknown,
    killThrowsError,
    killThrowsUnknown,
  ]
  const descriptors = new Map(
    allProcs.map(p => [p.pid, DISCONNECTED_PROBE] as const),
  )

  const afterTermProcs = [
    fixtureSurvivor,
    fffSurvivor,
    killThrowsError,
    killThrowsUnknown,
  ]
  const finalProcs = [fffSurvivor, killThrowsError]

  let readIndex = 0
  const snapshots = [
    // initial
    makeInventory({ descriptors, processes: allProcs }),
    // 7 SIGTERM revalidations
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    makeInventory({ descriptors, processes: allProcs }),
    // afterTerm
    makeInventory({ descriptors, processes: afterTermProcs }),
    // 4 SIGKILL revalidations (fff-mcp skips signal after revalidation)
    makeInventory({ descriptors, processes: afterTermProcs }),
    makeInventory({ descriptors, processes: afterTermProcs }),
    makeInventory({ descriptors, processes: afterTermProcs }),
    makeInventory({ descriptors, processes: afterTermProcs }),
    // final
    makeInventory({ descriptors, processes: finalProcs }),
  ]

  const waits: number[] = []
  const signals: Array<{ pid: number; signal: 'SIGKILL' | 'SIGTERM' }> = []
  let nowValue = 100

  const report = await runResourceSweep(
    { budgetMs: 5000, fix: true, repoRoot: '/tmp/repo' },
    {
      now: () => nowValue,
      readInventory: () => {
        const snapshot = snapshots[readIndex] ?? snapshots.at(-1)!
        readIndex += 1
        return snapshot
      },
      signal: (pid, sig) => {
        if (pid === 104 && sig === 'SIGTERM') {
          throw new Error('EPERM')
        }
        if (pid === 105 && sig === 'SIGTERM') {
          throw 'non-error-failure'
        }
        if (pid === 106 && sig === 'SIGKILL') {
          throw new RangeError('ESRCH')
        }
        if (pid === 107 && sig === 'SIGKILL') {
          throw 42
        }
        signals.push({ pid, signal: sig })
      },
      sleep: async ms => {
        waits.push(ms)
        nowValue += ms
      },
    },
  )

  assert.deepEqual(waits, [1000])
  assert.deepEqual(signals, [
    { pid: 101, signal: 'SIGTERM' },
    { pid: 102, signal: 'SIGTERM' },
    { pid: 103, signal: 'SIGTERM' },
    { pid: 106, signal: 'SIGTERM' },
    { pid: 107, signal: 'SIGTERM' },
    { pid: 102, signal: 'SIGKILL' },
  ])
  assert.deepEqual(report.errors, [
    'TERM failed for pid 104: Error',
    'TERM failed for pid 105: unknown error',
    'KILL failed for pid 106: RangeError',
    'KILL failed for pid 107: unknown error',
  ])
  assert.deepEqual(
    report.exited.map(p => p.pid),
    [101, 102, 104, 105, 107],
  )
  assert.deepEqual(
    report.survivors.map(p => p.pid),
    [103, 106],
  )
  assert.equal(report.polls, 0)
  assert.equal(report.protectedWaitExpired, false)
})

test('runResourceSweep revalidation skips disappeared, changed, zombie, or newly protected processes', async () => {
  const vanished = makeProcess({ pid: 201 })
  const becameZombie = makeProcess({ pid: 202 })
  const changedUid = makeProcess({ pid: 203 })
  const changedRole = makeProcess({ pid: 204, command: CHROME_CMD })
  const changedStartId = makeProcess({ pid: 205 })
  const becameProtectedKill = makeProcess({ pid: 206 })
  const becameProtectedTerm = makeProcess({ pid: 207 })

  const initialProcs = [
    vanished,
    becameZombie,
    changedUid,
    changedRole,
    changedStartId,
    becameProtectedKill,
    becameProtectedTerm,
  ]
  const descriptors = new Map(
    initialProcs.map(p => [p.pid, DISCONNECTED_PROBE] as const),
  )

  const protectedDescriptors = new Map(descriptors)
  protectedDescriptors.set(206, CONNECTED_PROBE)

  const afterTermProcs = [becameProtectedKill]
  const signals: Array<{ pid: number; signal: string }> = []
  let readIndex = 0
  const snapshots = [
    // initial
    makeInventory({ descriptors, processes: initialProcs }),
    // reval 201: vanished
    makeInventory({ descriptors, processes: [] }),
    // reval 202: zombie
    makeInventory({
      descriptors,
      processes: [{ ...becameZombie, state: 'Z+' }],
    }),
    // reval 203: uid mismatch
    makeInventory({
      descriptors,
      processes: [{ ...changedUid, uid: UID + 1 }],
    }),
    // reval 204: role changed
    makeInventory({
      descriptors,
      processes: [{ ...changedRole, command: FIXTURE_CMD }],
    }),
    // reval 205: immutable startId changed
    makeInventory({
      descriptors,
      processes: [{ ...changedStartId, startId: 'Tue Nov 21 00:00:00 2026' }],
    }),
    // reval 206: valid for SIGTERM
    makeInventory({ descriptors, processes: [becameProtectedKill] }),
    // reval 207: protected before SIGTERM
    makeInventory({
      descriptors: new Map([[207, CONNECTED_PROBE]]),
      processes: [becameProtectedTerm],
    }),
    // afterTerm: 206 now has connected descriptor -> in survivorReport.protected
    makeInventory({
      descriptors: protectedDescriptors,
      processes: afterTermProcs,
    }),
    // SIGKILL revalidation for 206: protected
    makeInventory({
      descriptors: protectedDescriptors,
      processes: afterTermProcs,
    }),
    // final: incomplete inventory pushes all candidates to survivors
    makeInventory({
      complete: false,
      descriptors: protectedDescriptors,
      processes: afterTermProcs,
    }),
  ]

  let time = 0
  const report = await runResourceSweep(
    { budgetMs: 1200, fix: true },
    {
      now: () => time,
      readInventory: () => {
        const snap = snapshots[readIndex] ?? snapshots.at(-1)!
        readIndex += 1
        return snap
      },
      signal: (pid, sig) => signals.push({ pid, signal: sig }),
      sleep: async ms => {
        time += ms
      },
    },
  )

  assert.deepEqual(signals, [{ pid: 206, signal: 'SIGTERM' }])
  assert.equal(report.survivors.length, initialProcs.length)
  assert.deepEqual(
    report.protected.map(p => p.pid),
    [206],
  )
})

test('runResourceSweep handles timeouts inside SIGTERM and SIGKILL loops', async () => {
  const procA = makeProcess({ pid: 301 })
  const procB = makeProcess({ pid: 302 })
  const descriptors = new Map([
    [301, DISCONNECTED_PROBE],
    [302, DISCONNECTED_PROBE],
  ])
  const base = makeInventory({ descriptors, processes: [procA, procB] })

  // Timeout right after readInventory inside SIGTERM loop (line 158)
  // and timeout before second candidate in SIGTERM loop (line 150)
  let t1 = 0
  let r1 = 0
  const reportTermTimeout = await runResourceSweep(
    { budgetMs: 100, fix: true },
    {
      now: () => t1,
      readInventory: () => {
        r1 += 1
        if (r1 === 2) {
          t1 = 100
        }
        return base
      },
      signal: () => {
        throw new Error('should not signal')
      },
    },
  )
  assert.equal(reportTermTimeout.timedOut, true)
  assert.equal(reportTermTimeout.signalled.length, 0)

  // Timeout at start of SIGTERM loop before reading first candidate (line 150)
  let t1b = 0
  let nowCalls1b = 0
  const reportImmediateTermLoopTimeout = await runResourceSweep(
    { budgetMs: 100, fix: true },
    {
      now: () => {
        nowCalls1b += 1
        // call 1: deadline=100; call 2: post-first-read (<100); call 3: loop entry (>=100)
        if (nowCalls1b >= 3) {
          t1b = 100
        }
        return t1b
      },
      readInventory: () => base,
      signal: () => {
        throw new Error('should not signal')
      },
    },
  )
  assert.equal(reportImmediateTermLoopTimeout.timedOut, true)

  // Timeout during SIGKILL loop: first candidate times out after readInventory (line 204),
  // second candidate times out at start of loop (line 196)
  let t2 = 0
  let r2 = 0
  const signals2: Array<{ pid: number; signal: string }> = []
  const reportKillTimeout = await runResourceSweep(
    { budgetMs: 500, fix: true },
    {
      now: () => t2,
      readInventory: () => {
        r2 += 1
        if (r2 === 5) {
          // 1: initial, 2..3: SIGTERM revals, 4: afterTerm, 5: first SIGKILL reval
          t2 = 500
        }
        return base
      },
      signal: (pid, sig) => signals2.push({ pid, signal: sig }),
      sleep: async () => {},
    },
  )
  assert.equal(reportKillTimeout.timedOut, true)
  assert.deepEqual(signals2, [
    { pid: 301, signal: 'SIGTERM' },
    { pid: 302, signal: 'SIGTERM' },
  ])

  // Timeout at entry of SIGKILL loop (line 196)
  let t3 = 0
  let r3 = 0
  const reportKillLoopEntryTimeout = await runResourceSweep(
    { budgetMs: 500, fix: true },
    {
      now: () => t3,
      readInventory: () => {
        r3 += 1
        if (r3 === 4) {
          // 4: afterTerm finishes, then SIGKILL loop checks now() >= deadline
          t3 = 500
        }
        return base
      },
      signal: () => {},
      sleep: async () => {},
    },
  )
  assert.equal(reportKillLoopEntryTimeout.timedOut, true)
})

test('runResourceSweep polls protected processes and merges reports across iterations', async () => {
  const protectedProc = makeProcess({ pid: 401 })
  const candidateProc = makeProcess({ pid: 402 })

  const protectedOnly = makeInventory({
    descriptors: new Map([[401, CONNECTED_PROBE]]),
    errors: ['initial-warning'],
    processes: [protectedProc],
  })
  const protectedPlusConnectedCandidate = makeInventory({
    descriptors: new Map([
      [401, CONNECTED_PROBE],
      [402, CONNECTED_PROBE],
    ]),
    errors: ['initial-warning', 'poll-1-warning'],
    processes: [protectedProc, candidateProc],
  })
  const protectedPlusReadyCandidate = makeInventory({
    descriptors: new Map([
      [401, CONNECTED_PROBE],
      [402, DISCONNECTED_PROBE],
    ]),
    errors: ['poll-2-warning'],
    processes: [protectedProc, candidateProc],
  })
  const candidateExitedProtectedRemains = makeInventory({
    descriptors: new Map([[401, CONNECTED_PROBE]]),
    processes: [protectedProc],
  })
  const allCleared = makeInventory({
    descriptors: new Map(),
    processes: [],
  })

  let time = 0
  let readIndex = 0
  const snapshots = [
    // initial runResourceSweepOnce (no candidates -> first, afterTerm, final) -> 401 protected
    protectedOnly,
    protectedOnly,
    protectedOnly,
    // poll 1 -> classification has no candidates (401 & 402 protected)
    protectedPlusConnectedCandidate,
    // poll 2 -> classification has candidate 402 -> invokes runResourceSweepOnce:
    protectedPlusReadyCandidate, // poll 2 classification read
    protectedPlusReadyCandidate, // initial inside poll 2's runResourceSweepOnce
    protectedPlusReadyCandidate, // SIGTERM reval for 402
    candidateExitedProtectedRemains, // afterTerm (402 exited)
    candidateExitedProtectedRemains, // final
    // poll 3 -> all cleared!
    allCleared,
  ]
  const sleeps: number[] = []
  const signals: Array<{ pid: number; signal: string }> = []

  const report = await runResourceSweep(
    { budgetMs: 10_000, fix: true },
    {
      now: () => time,
      readInventory: () => {
        const snap = snapshots[readIndex] ?? snapshots.at(-1)!
        readIndex += 1
        return snap
      },
      signal: (pid, sig) => signals.push({ pid, signal: sig }),
      sleep: async ms => {
        sleeps.push(ms)
        time += ms
      },
    },
  )

  assert.deepEqual(sleeps, [250, 500, 1000, 1000])
  assert.deepEqual(signals, [{ pid: 402, signal: 'SIGTERM' }])
  assert.equal(report.polls, 3)
  assert.equal(report.protectedWaitExpired, false)
  assert.deepEqual(report.errors, [
    'initial-warning',
    'poll-1-warning',
    'poll-2-warning',
  ])
  assert.deepEqual(
    report.exited.map(p => p.pid),
    [402],
  )
  assert.deepEqual(
    report.selected.map(p => p.pid),
    [402],
  )
  assert.deepEqual(report.signalled, [{ pid: 402, signal: 'SIGTERM' }])
})

test('runResourceSweep exits poll loop on deadline expiry (post-wait and zero-delay)', async () => {
  const protectedProc = makeProcess({ pid: 501 })
  const inv = makeInventory({
    descriptors: new Map([[501, CONNECTED_PROBE]]),
    processes: [protectedProc],
  })

  // Case A: wait advances time to deadline -> line 346 break, protectedWaitExpired = true
  let tA = 0
  const reportExpiredAfterWait = await runResourceSweep(
    { budgetMs: 250, fix: true },
    {
      now: () => tA,
      readInventory: () => inv,
      sleep: async ms => {
        tA += ms
      },
    },
  )
  assert.equal(reportExpiredAfterWait.polls, 0)
  assert.equal(reportExpiredAfterWait.protectedWaitExpired, true)

  // Case B: now() reaches deadline between line 340 check and line 341 delay calc -> line 342 break
  let calls = 0
  const reportZeroDelay = await runResourceSweep(
    { budgetMs: 100, fix: true },
    {
      now: () => {
        calls += 1
        // 1: deadline=100, 2: runResourceSweepOnce initial check=0, 3: while loop check=0, 4: delay calc=100
        return calls >= 4 ? 100 : 0
      },
      readInventory: () => inv,
      sleep: async () => {
        throw new Error('should not sleep when delay <= 0')
      },
    },
  )
  assert.equal(reportZeroDelay.polls, 0)
  assert.equal(reportZeroDelay.protectedWaitExpired, true)
})

test('runResourceSweep prevents duplicate protected entries and supports default signal dependency', async t => {
  const killCalls: Array<{ pid: number; signal: string | number | undefined }> =
    []
  t.mock.method(process, 'kill', (pid: number, sig?: string | number): true => {
    killCalls.push({ pid, signal: sig })
    return true
  })

  const proc = makeProcess({ pid: 601, command: CHROME_CMD })
  const invDisconnected = makeInventory({
    descriptors: new Map([[601, DISCONNECTED_PROBE]]),
    processes: [proc],
  })
  // Also include a process that stays protected from initial through afterTerm
  // where survivorReport.protected already matches report.protected (line 251 dedup)
  const alreadyProtected = makeProcess({ pid: 602, command: CHROME_CMD })
  const invWithProtected = makeInventory({
    descriptors: new Map([
      [601, DISCONNECTED_PROBE],
      [602, CONNECTED_PROBE],
    ]),
    processes: [proc, alreadyProtected],
  })

  let step = 0
  let nowTime = 0
  const report = await runResourceSweep(
    { budgetMs: 1200, fix: true },
    {
      now: () => nowTime,
      readInventory: () => {
        step += 1
        return step === 1 ? invWithProtected : invDisconnected
      },
      sleep: async ms => {
        nowTime += ms
      },
    },
  )

  assert.equal(report.polls, 0)
  assert.ok(killCalls.some(c => c.pid === 601 && c.signal === 'SIGTERM'))
  assert.ok(killCalls.some(c => c.pid === 601 && c.signal === 'SIGKILL'))
})

test('runResourceSweep dry-run works with default dependencies', async () => {
  const report = await runResourceSweep({ budgetMs: 1, fix: false })
  assert.equal(typeof report.sampledRssKb, 'number')
  assert.ok(Array.isArray(report.largestConsumers))
})
