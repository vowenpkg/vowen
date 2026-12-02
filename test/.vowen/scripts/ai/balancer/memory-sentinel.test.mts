import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import {
  EMERGENCY_RUNAWAY_LIMIT_BYTES,
  formatBytes,
  isActionable,
  isPileupActionable,
  largestMemberOf,
  pileVerdict,
  sampleProcesses,
  sampleProcessesAsync,
  SENTINEL_SAMPLE_INTERVAL_MS,
  sentinelTick,
  startMemorySentinel,
  worstRunaway,
} from '../../../../../.vowen/scripts/ai/balancer/memory-sentinel.mts'
import type { SentinelVerdict } from '../../../../../.vowen/scripts/ai/balancer/memory-sentinel.mts'
import {
  GIB,
  MIB,
  PILEUP_GROWTH_MIN_COUNT,
  PILEUP_GROWTH_SAMPLES,
} from '../../../../../.vowen/scripts/process/memory/runaway.mts'
import type { ProcessSample } from '../../../../../.vowen/scripts/process/memory/runaway.mts'

function makeProc(overrides: Partial<ProcessSample> = {}): ProcessSample {
  return {
    command: 'node worker.mjs',
    elapsedSec: 10,
    pcpu: 1.0,
    pid: 5000,
    ppid: 100,
    rssBytes: 100 * MIB,
    ...overrides,
  }
}

function createFakePs(
  dir: string,
  behavior: { readonly exitCode?: number; readonly stdout?: string },
): string {
  const psPath = path.join(dir, 'ps')
  writeFileSync(
    psPath,
    `#!/bin/sh
printf '%s' ${JSON.stringify(behavior.stdout ?? '')}
exit ${behavior.exitCode ?? 0}
`,
  )
  chmodSync(psPath, 0o755)
  return dir
}

test('sampleProcesses and sampleProcessesAsync parse ps output and fail closed', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-sentinel-ps-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const savedPath = process.env.PATH
  t.after(() => {
    process.env.PATH = savedPath
  })

  // 1. Valid ps rows
  const okDir = mkdtempSync(path.join(tmp, 'ok-'))
  createFakePs(okDir, {
    stdout: '  4123   100  20480  12.5  01:30 node /tmp/agent.mjs\n',
  })
  process.env.PATH = `${okDir}:${savedPath ?? ''}`

  const syncRows = sampleProcesses()
  assert.equal(syncRows.length, 1)
  assert.equal(syncRows[0]!.pid, 4123)
  assert.equal(syncRows[0]!.rssBytes, 20_480 * 1024)

  const asyncRows = await sampleProcessesAsync()
  assert.equal(asyncRows.length, 1)
  assert.equal(asyncRows[0]!.pid, 4123)

  // 2. Non-zero exit code -> []
  const failDir = mkdtempSync(path.join(tmp, 'fail-'))
  createFakePs(failDir, {
    exitCode: 1,
    stdout: '4123 100 20480 1.0 00:05 node',
  })
  process.env.PATH = `${failDir}:${savedPath ?? ''}`
  assert.deepEqual(sampleProcesses(), [])
  assert.deepEqual(await sampleProcessesAsync(), [])

  // 3. Empty stdout with exit 0 -> []
  const emptyDir = mkdtempSync(path.join(tmp, 'empty-'))
  createFakePs(emptyDir, { exitCode: 0, stdout: '' })
  process.env.PATH = `${emptyDir}:${savedPath ?? ''}`
  assert.deepEqual(sampleProcesses(), [])
  assert.deepEqual(await sampleProcessesAsync(), [])
})

test('isPileupActionable and isActionable enforce identity, critical daemons, and candidate markers', () => {
  // Identity checks (default selfPid = process.pid and explicit selfPid)
  assert.equal(isPileupActionable(makeProc({ pid: process.pid })), false)
  assert.equal(
    isPileupActionable(makeProc({ pid: 42 }), { selfPid: 42 }),
    false,
  )
  assert.equal(isPileupActionable(makeProc({ pid: 1 })), false)
  assert.equal(isPileupActionable(makeProc({ pid: 0 })), false)

  assert.equal(isActionable(makeProc({ pid: process.pid })), false)
  assert.equal(isActionable(makeProc({ pid: 42 }), { selfPid: 42 }), false)
  assert.equal(isActionable(makeProc({ pid: 1 })), false)

  // Session-critical daemons are never actionable in either rung
  const critical = makeProc({
    command: 'node /repo/.vowen/scripts/ai/balancer/proxy.mts --port 7778',
    pid: 2000,
  })
  assert.equal(isPileupActionable(critical, { selfPid: 9999 }), false)
  assert.equal(isActionable(critical, { selfPid: 9999 }), false)

  // Non-candidate arbitrary executable: pileup-actionable, NOT size-actionable
  const sfw = makeProc({ command: '/tmp/sfw --loop', pid: 2001 })
  assert.equal(isPileupActionable(sfw, { selfPid: 9999 }), true)
  assert.equal(isActionable(sfw, { selfPid: 9999 }), false)

  // ra-jit variants and candidate markers (case-insensitive)
  for (const command of [
    'ra-jit',
    '/usr/local/bin/ra-jit --serve',
    'C:\\bin\\ra-jit.exe',
    'CLAUDE --dangerously-skip-permissions',
    'node script.mjs',
    'opencode run',
    'vitest --run',
  ]) {
    assert.equal(
      isActionable(makeProc({ command, pid: 3000 }), { selfPid: 9999 }),
      true,
      `expected actionable: ${command}`,
    )
  }
})

test('worstRunaway selects the single largest actionable process at or over limitBytes', () => {
  assert.equal(worstRunaway([], 1 * GIB), undefined)

  const procs: ProcessSample[] = [
    makeProc({ command: '/tmp/other-app', pid: 100, rssBytes: 20 * GIB }),
    makeProc({ command: 'node small.mjs', pid: 101, rssBytes: 512 * MIB }),
    makeProc({ command: 'node big.mjs', pid: 102, rssBytes: 4 * GIB }),
    makeProc({ command: 'vitest worker', pid: 103, rssBytes: 2 * GIB }),
    makeProc({ command: 'claude session', pid: 104, rssBytes: 6 * GIB }),
    makeProc({
      command: 'node self.mjs',
      pid: process.pid,
      rssBytes: 10 * GIB,
    }),
  ]

  const worst = worstRunaway(procs, 1 * GIB)
  assert.equal(worst?.pid, 104)

  const withExplicitSelf = worstRunaway(
    procs.filter(proc => proc.pid !== process.pid),
    1 * GIB,
    { selfPid: 104 },
  )
  assert.equal(withExplicitSelf?.pid, 102)
})

test('formatBytes formats MiB below 1 GiB and GiB at or above 1 GiB', () => {
  assert.equal(formatBytes(512 * MIB), '512 MiB')
  assert.equal(formatBytes(1 * GIB), '1.0 GiB')
  assert.equal(formatBytes(2.5 * GIB), '2.5 GiB')
})

test('largestMemberOf matches full executable paths and */name spread keys', () => {
  const procs: ProcessSample[] = [
    makeProc({ command: 'node other.mjs', pid: 10, rssBytes: 900 * MIB }),
    makeProc({ command: '/tmp/d1/sfw a', pid: 11, rssBytes: 50 * MIB }),
    makeProc({ command: '/tmp/d2/sfw b', pid: 12, rssBytes: 120 * MIB }),
    makeProc({ command: '/tmp/d3/sfw c', pid: 13, rssBytes: 80 * MIB }),
  ]

  assert.equal(largestMemberOf(procs, '/tmp/d1/sfw')?.pid, 11)
  assert.equal(largestMemberOf(procs, '*/sfw')?.pid, 12)
  assert.equal(largestMemberOf(procs, '/nonexistent/bin'), undefined)
})

test('pileVerdict returns killed verdict only for sustained growing pileups', () => {
  const procs: ProcessSample[] = Array.from(
    { length: PILEUP_GROWTH_MIN_COUNT },
    (_, index) =>
      makeProc({
        command: `/tmp/dir-${index}/sfw --worker`,
        pid: 2000 + index,
        rssBytes: (index + 1) * 10 * MIB,
      }),
  )
  const counts = new Map([
    ['*/sfw', { count: PILEUP_GROWTH_MIN_COUNT, rssBytes: 780 * MIB }],
  ])

  assert.equal(pileVerdict(procs, counts, new Map([['*/sfw', 2]])), undefined)

  const verdict = pileVerdict(
    procs,
    counts,
    new Map([['*/sfw', PILEUP_GROWTH_SAMPLES]]),
  )
  assert.equal(verdict?.action, 'killed')
  assert.equal(verdict?.proc?.pid, 2000 + PILEUP_GROWTH_MIN_COUNT - 1)
  assert.match(verdict?.reason ?? '', /12 copies of \*\/sfw/)
})

test('sentinelTick covers defaults, active-run descendants, pileups, watching, emergency, and two-sample kills', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-sentinel-tick-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const emptyPsDir = mkdtempSync(path.join(tmp, 'ps-'))
  createFakePs(emptyPsDir, { exitCode: 0, stdout: '' })
  const savedPath = process.env.PATH
  const homedirMock = mock.method(os, 'homedir', () => tmp)
  t.after(() => {
    process.env.PATH = savedPath
    homedirMock.mock.restore()
  })
  process.env.PATH = `${emptyPsDir}:${savedPath ?? ''}`

  // 1. Default options path -> none
  const defaultVerdict = sentinelTick()
  assert.equal(defaultVerdict.action, 'none')
  assert.equal(defaultVerdict.reason, 'no process over the limit')

  // 2. Active-run descendants (root -> child -> grandchild, plus shared root edge) are spared
  const protectedProcs: ProcessSample[] = [
    makeProc({
      command: 'node runner.mjs',
      pid: 400,
      ppid: 1,
      rssBytes: 10 * GIB,
    }),
    makeProc({
      command: 'node child.mjs',
      pid: 401,
      ppid: 400,
      rssBytes: 12 * GIB,
    }),
    makeProc({
      command: 'node grandchild.mjs',
      pid: 402,
      ppid: 401,
      rssBytes: 14 * GIB,
    }),
  ]
  const activeRunVerdict = sentinelTick({
    activeRunPids: new Set([400, 401]),
    limitBytes: 1 * GIB,
    procs: protectedProcs,
    selfPid: 9999,
  })
  assert.equal(activeRunVerdict.action, 'none')

  // 3. Watching -> two-sample kill
  const runaway = makeProc({
    command: 'node leak.mjs',
    pid: 5500,
    rssBytes: 2 * GIB,
  })
  const firstSample = sentinelTick({
    activeRunPids: new Set(),
    limitBytes: 1 * GIB,
    procs: [runaway],
    selfPid: 9999,
  })
  assert.equal(firstSample.action, 'watching')
  assert.equal(firstSample.proc?.pid, 5500)
  assert.match(firstSample.reason, /first sample over 1\.0 GiB/)

  const secondSample = sentinelTick({
    activeRunPids: new Set(),
    limitBytes: 1 * GIB,
    priorPid: firstSample.proc?.pid,
    procs: [runaway],
    selfPid: 9999,
  })
  assert.equal(secondSample.action, 'killed')
  assert.equal(secondSample.proc?.pid, 5500)
  assert.match(secondSample.reason, /held 2\.0 GiB across two samples/)

  // 4. Emergency runaway kills on first sample
  const emergency = makeProc({
    command: 'claude runaway',
    pid: 5600,
    rssBytes: EMERGENCY_RUNAWAY_LIMIT_BYTES,
  })
  const emergencyVerdict = sentinelTick({
    activeRunPids: new Set(),
    limitBytes: 8 * GIB,
    procs: [emergency],
    selfPid: 9999,
  })
  assert.equal(emergencyVerdict.action, 'killed')
  assert.equal(emergencyVerdict.proc?.pid, 5600)
  assert.match(emergencyVerdict.reason, /emergency limit/)

  // 5. Growing pileup kills immediately once growth streak reaches threshold
  const pileProcs: ProcessSample[] = Array.from(
    { length: PILEUP_GROWTH_MIN_COUNT },
    (_, index) =>
      makeProc({
        command: '/tmp/sfw --spawn',
        pid: 6000 + index,
        rssBytes: 64 * MIB,
      }),
  )
  const pileKill = sentinelTick({
    activeRunPids: new Set(),
    growthStreaks: new Map([['/tmp/sfw', PILEUP_GROWTH_SAMPLES - 1]]),
    limitBytes: 8 * GIB,
    priorCounts: new Map([
      ['/tmp/sfw', { count: PILEUP_GROWTH_MIN_COUNT - 1, rssBytes: 600 * MIB }],
    ]),
    procs: pileProcs,
    selfPid: 9999,
  })
  assert.equal(pileKill.action, 'killed')
  assert.match(pileKill.reason, /12 copies of \/tmp\/sfw/)
})

test('startMemorySentinel handles none, watching, killed, re-entrancy, stop-mid-sample, and errors', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-sentinel-start-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const homedirMock = mock.method(os, 'homedir', () => tmp)
  const stderrChunks: string[] = []
  const stderrMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  const killCalls: Array<{ pid: number; signal: string | number | undefined }> =
    []
  const killMock = mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number) => {
      killCalls.push({ pid, signal })
      return true
    },
  )
  t.after(() => {
    homedirMock.mock.restore()
    stderrMock.mock.restore()
    killMock.mock.restore()
  })

  // Capture interval callbacks deterministically so ticks never flake on timers.
  const callbacks: Array<() => void> = []
  const clearedIds: unknown[] = []
  let nextTimerId = 1
  const setIntervalMock = mock.method(
    globalThis,
    'setInterval',
    (fn: () => void) => {
      callbacks.push(fn)
      const id = nextTimerId++
      return {
        id,
        unref() {
          return this
        },
      } as unknown as ReturnType<typeof setInterval>
    },
  )
  const clearIntervalMock = mock.method(
    globalThis,
    'clearInterval',
    (timer: { id?: number }) => {
      clearedIds.push(timer?.id)
    },
  )
  t.after(() => {
    setIntervalMock.mock.restore()
    clearIntervalMock.mock.restore()
  })

  const flushMicrotasks = async () => {
    await new Promise<void>(resolve => {
      setImmediate(resolve)
    })
    await new Promise<void>(resolve => {
      setImmediate(resolve)
    })
  }

  // 1. Default options smoke test + immediate stop
  const stopDefault = startMemorySentinel()
  assert.equal(callbacks.length, 1)
  stopDefault()
  // Invoking the queued callback after stop() hits `if (sampling || stopped) return`.
  callbacks[0]!()
  await flushMicrotasks()

  // 2. none -> watching -> killed -> error recovery
  const emergencyProc = makeProc({
    command: 'node giant.mjs',
    pid: 7777,
    rssBytes: EMERGENCY_RUNAWAY_LIMIT_BYTES,
  })
  const watchProc = makeProc({
    command: 'node watch.mjs',
    pid: 7778,
    rssBytes: EMERGENCY_RUNAWAY_LIMIT_BYTES - 1,
  })
  // Note: sentinelTick defaults to runawayLimitBytes() (>= 8 GiB), and
  // EMERGENCY_RUNAWAY_LIMIT_BYTES is 24 GiB, so watchProc is between 8 GiB and 24 GiB
  // unless system memory > 96 GiB. Clamp watchProc safely below EMERGENCY if needed.
  assert.ok(watchProc.rssBytes < EMERGENCY_RUNAWAY_LIMIT_BYTES)

  const verdicts: SentinelVerdict[] = []
  let phase = 0
  const stopMain = startMemorySentinel({
    intervalMs: SENTINEL_SAMPLE_INTERVAL_MS,
    onVerdict: verdict => verdicts.push(verdict),
    sample: async () => {
      phase += 1
      if (phase === 1) {
        return []
      }
      if (phase === 2) {
        return [watchProc]
      }
      if (phase === 3) {
        return [emergencyProc]
      }
      throw new Error('ps exploded')
    },
  })
  const tickMain = callbacks[1]!

  // Phase 1: none
  tickMain()
  await flushMicrotasks()
  assert.equal(verdicts.length, 0)

  // Phase 2: watching (returns early before stderr/kill/onVerdict)
  tickMain()
  await flushMicrotasks()
  assert.equal(verdicts.length, 0)

  // Phase 3: killed
  tickMain()
  await flushMicrotasks()
  assert.equal(verdicts.length, 1)
  assert.equal(verdicts[0]!.action, 'killed')
  assert.deepEqual(killCalls, [{ pid: 7777, signal: 'SIGTERM' }])
  assert.match(stderrChunks.join(''), /ai-balancer memory sentinel: pid 7777/)

  // Phase 4: sample rejects -> caught and swallowed
  tickMain()
  await flushMicrotasks()
  stopMain()

  // 3. Re-entrancy guard (sampling === true) and stop-while-sampling guard (stopped after await)
  let resolveSlowSample!: (rows: ProcessSample[]) => void
  const stopSlow = startMemorySentinel({
    intervalMs: 10,
    sample: () =>
      new Promise<ProcessSample[]>(resolve => {
        resolveSlowSample = resolve
      }),
  })
  const tickSlow = callbacks[2]!
  tickSlow()
  // Second call while first is still awaiting hits `if (sampling || stopped) return`.
  tickSlow()
  stopSlow()
  resolveSlowSample([emergencyProc])
  await flushMicrotasks()
  // Stopped mid-sample, so killCalls did not grow.
  assert.equal(killCalls.length, 1)
})
