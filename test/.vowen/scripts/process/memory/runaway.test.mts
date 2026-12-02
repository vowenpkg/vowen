import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  advanceGrowthStreaks,
  commandPileups,
  executableOf,
  GIB,
  growingPileups,
  isSessionCriticalDaemon,
  KIB,
  MIB,
  nameGroupKey,
  parseEtimeSeconds,
  parseProcessSamples,
  PILEUP_FLOOR_BYTES,
  PILEUP_GROWTH_MIN_COUNT,
  PILEUP_GROWTH_SAMPLES,
  PILEUP_MIN_COUNT,
  pileupCounts,
  pileupLimitBytes,
  PS_SAMPLE_ARGS,
  RUNAWAY_FLOOR_BYTES,
  runawayLimitBytes,
  SESSION_CRITICAL_PATTERNS,
  type ProcessSample,
} from '../../../../../.vowen/scripts/process/memory/runaway.mts'

function sample(overrides: Partial<ProcessSample> = {}): ProcessSample {
  return {
    command: '/usr/bin/worker --flag',
    elapsedSec: 10,
    pcpu: 1.5,
    pid: 100,
    ppid: 1,
    rssBytes: 64 * MIB,
    ...overrides,
  }
}

describe('memory runaway policy', () => {
  it('identifies session-critical daemon commands across separators', () => {
    assert.ok(SESSION_CRITICAL_PATTERNS.length >= 3)
    assert.equal(
      isSessionCriticalDaemon(
        'node /repo/.vowen/scripts/ai/balancer/proxy.mts --port 7778',
      ),
      true,
    )
    assert.equal(
      isSessionCriticalDaemon(
        String.raw`C:\repo\.vowen\scripts\ai\balancer\service.mts`,
      ),
      true,
    )
    assert.equal(
      isSessionCriticalDaemon('/usr/bin/node /path/memory-sentinel.mts'),
      true,
    )
    assert.equal(isSessionCriticalDaemon('/usr/bin/node worker.mts'), false)
  })

  it('computes runaway and pileup byte budgets from system memory', () => {
    assert.equal(KIB, 1024)
    assert.equal(MIB, 1024 * 1024)
    assert.equal(GIB, 1024 * 1024 * 1024)

    assert.equal(pileupLimitBytes({ totalBytes: 16 * GIB }), 2 * GIB)
    assert.equal(pileupLimitBytes({ totalBytes: 64 * GIB }), PILEUP_FLOOR_BYTES)
    assert.equal(typeof pileupLimitBytes(), 'number')

    assert.equal(
      runawayLimitBytes({ totalBytes: 16 * GIB }),
      RUNAWAY_FLOOR_BYTES,
    )
    assert.equal(runawayLimitBytes({ totalBytes: 64 * GIB }), 16 * GIB)
    assert.equal(typeof runawayLimitBytes(), 'number')
  })

  it('normalizes group keys and resolves executables with spaces on disk', t => {
    assert.equal(nameGroupKey('/usr/local/bin/node'), '*/node')
    assert.equal(nameGroupKey('node'), '*/node')

    assert.equal(executableOf('   '), '')
    assert.equal(
      executableOf('/nonexistent/bin/tool --arg 1'),
      '/nonexistent/bin/tool',
    )

    const dir = mkdtempSync(path.join(os.tmpdir(), 'runaway-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const spacedDir = path.join(dir, 'My App')
    mkdirSync(spacedDir, { recursive: true })
    const spacedExe = path.join(spacedDir, 'helper binary')
    writeFileSync(spacedExe, '')

    const resolved = executableOf(`${spacedExe} --mode fast --port 8080`)
    assert.equal(resolved, spacedExe.replaceAll('\\', '/'))
  })

  it('parses ps etime strings and sample rows safely', () => {
    assert.deepEqual(PS_SAMPLE_ARGS, [
      '-A',
      '-o',
      'pid=,ppid=,rss=,pcpu=,etime=,command=',
    ])

    assert.equal(parseEtimeSeconds('05:23'), 323)
    assert.equal(parseEtimeSeconds('1:02:30'), 3750)
    assert.equal(parseEtimeSeconds('2-04:00:00'), 187_200)
    assert.equal(parseEtimeSeconds('1:2:3:4'), 0)
    assert.equal(parseEtimeSeconds('bad:time'), 0)
    assert.equal(parseEtimeSeconds('xx-01:00'), 60)

    const output = [
      '',
      '   short line   ',
      'abc 1 100 0.0 01:00 /bin/badpid',
      '10 1 notnum 0.0 01:00 /bin/badrss',
      '101 noppid 2048 nopcpu 05:23 /usr/bin/node script.mts --flag\r',
      '102 1 1024 12.5 1-00:00:00 /usr/bin/worker',
    ].join('\n')

    const parsed = parseProcessSamples(output)
    assert.equal(parsed.length, 2)
    assert.deepEqual(parsed[0], {
      command: '/usr/bin/node script.mts --flag',
      elapsedSec: 323,
      pcpu: 0,
      pid: 101,
      ppid: 0,
      rssBytes: 2048 * 1024,
    })
    assert.deepEqual(parsed[1], {
      command: '/usr/bin/worker',
      elapsedSec: 86_400,
      pcpu: 12.5,
      pid: 102,
      ppid: 1,
      rssBytes: 1024 * 1024,
    })
  })

  it('tallies pileup counts and merges name groups once parent spread hits threshold', () => {
    const procs: ProcessSample[] = [
      sample({ command: '   ', rssBytes: 100 }),
      sample({ command: 'barebin --x', rssBytes: 10 }),
      sample({ command: 'barebin --y', rssBytes: 20 }),
      ...Array.from({ length: 8 }, (_, idx) =>
        sample({ command: `/tmp/sfw-${idx}/sfw --loop`, rssBytes: 50 }),
      ),
      sample({ command: '/opt/one/other', rssBytes: 30 }),
    ]

    const counts = pileupCounts(procs)
    assert.deepEqual(counts.get('barebin'), { count: 2, rssBytes: 30 })
    assert.deepEqual(counts.get('*/sfw'), { count: 8, rssBytes: 400 })
    assert.equal(counts.has('*/other'), false)

    const customCounts = pileupCounts(procs, { minParents: 1 })
    assert.deepEqual(customCounts.get('*/other'), { count: 1, rssBytes: 30 })
    assert.deepEqual(customCounts.get('*/barebin'), { count: 2, rssBytes: 30 })
  })

  it('tracks growth streaks and reports growing pileups worst-first', () => {
    const prior = new Map([
      ['/bin/rising', { count: 10, rssBytes: 100 }],
      ['/bin/flat', { count: 15, rssBytes: 150 }],
      ['/bin/falling', { count: 20, rssBytes: 200 }],
    ])
    const current = new Map([
      ['/bin/rising', { count: 12, rssBytes: 120 }],
      ['/bin/flat', { count: 15, rssBytes: 150 }],
      ['/bin/falling', { count: 18, rssBytes: 180 }],
      ['/bin/new', { count: 5, rssBytes: 50 }],
      ['/bin/fresh-rise', { count: 3, rssBytes: 30 }],
    ])
    const initialStreaks = new Map([
      ['/bin/rising', 2],
      ['/bin/flat', 5],
    ])
    const updated = advanceGrowthStreaks(initialStreaks, prior, current)
    assert.equal(updated.get('/bin/rising'), 3)
    assert.equal(updated.has('/bin/flat'), false)
    assert.equal(updated.has('/bin/falling'), false)
    assert.equal(updated.has('/bin/new'), false)

    // First rise without an existing streak entry starts at 1
    const secondPrior = new Map([
      ['/bin/fresh-rise', { count: 1, rssBytes: 10 }],
    ])
    const fresh = advanceGrowthStreaks(new Map(), secondPrior, current)
    assert.equal(fresh.get('/bin/fresh-rise'), 1)

    const procs: ProcessSample[] = [
      ...Array.from({ length: PILEUP_GROWTH_MIN_COUNT }, () =>
        sample({ command: '/bin/alpha', rssBytes: 10 }),
      ),
      ...Array.from({ length: PILEUP_GROWTH_MIN_COUNT + 3 }, () =>
        sample({ command: '/bin/beta', rssBytes: 20 }),
      ),
      ...Array.from({ length: 4 }, () =>
        sample({ command: '/bin/too-few', rssBytes: 10 }),
      ),
      ...Array.from({ length: PILEUP_GROWTH_MIN_COUNT + 5 }, () =>
        sample({ command: '/bin/short-streak', rssBytes: 10 }),
      ),
      ...Array.from({ length: PILEUP_GROWTH_MIN_COUNT + 5 }, () =>
        sample({ command: '/bin/no-streak', rssBytes: 10 }),
      ),
    ]
    const streaks = new Map([
      ['/bin/alpha', PILEUP_GROWTH_SAMPLES],
      ['/bin/beta', PILEUP_GROWTH_SAMPLES + 1],
      ['/bin/too-few', 10],
      ['/bin/short-streak', PILEUP_GROWTH_SAMPLES - 1],
    ])
    const findings = growingPileups(streaks, procs)
    assert.deepEqual(findings, [
      {
        count: PILEUP_GROWTH_MIN_COUNT + 3,
        executable: '/bin/beta',
        rssBytes: (PILEUP_GROWTH_MIN_COUNT + 3) * 20,
      },
      {
        count: PILEUP_GROWTH_MIN_COUNT,
        executable: '/bin/alpha',
        rssBytes: PILEUP_GROWTH_MIN_COUNT * 10,
      },
    ])

    const custom = growingPileups(new Map([['/bin/too-few', 1]]), procs, {
      minCount: 3,
      minSamples: 1,
    })
    assert.deepEqual(custom, [
      { count: 4, executable: '/bin/too-few', rssBytes: 40 },
    ])
  })

  it('detects command pileups by count or aggregate bytes for multi-member groups', () => {
    const procs: ProcessSample[] = [
      sample({ command: '   ', rssBytes: 10 * GIB }),
      // Single giant process must NOT qualify as a pileup
      sample({ command: '/bin/single-giant', rssBytes: 10 * GIB }),
      // Two large processes exceed maxBytes
      sample({ command: '/bin/two-large', rssBytes: 300 }),
      sample({ command: '/bin/two-large', rssBytes: 300 }),
      // Many small processes reach minCount
      ...Array.from({ length: 5 }, () =>
        sample({ command: '/bin/many-small', rssBytes: 10 }),
      ),
      // Below both thresholds
      sample({ command: '/bin/quiet', rssBytes: 50 }),
      sample({ command: '/bin/quiet', rssBytes: 50 }),
    ]

    assert.equal(PILEUP_MIN_COUNT, 64)
    const findings = commandPileups(procs, { maxBytes: 500, minCount: 5 })
    assert.deepEqual(findings, [
      { count: 5, executable: '/bin/many-small', rssBytes: 50 },
      { count: 2, executable: '/bin/two-large', rssBytes: 600 },
    ])

    // Default options path
    assert.deepEqual(
      commandPileups([sample({ command: '/bin/ok', rssBytes: 10 })]),
      [],
    )
  })
})
