import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readTestCpuProfile,
  summarizeTestProfileTiming,
} from '../../../../.vowen/scripts/test/profile-report.mts'

function writeProfile(dir: string, filename: string, data: unknown): string {
  const file = path.join(dir, filename)
  writeFileSync(file, JSON.stringify(data), 'utf8')
  return file
}

test('summarizeTestProfileTiming computes min, median, max, and optional stddev', () => {
  const oddProfiling = summarizeTestProfileTiming(
    [
      { elapsedMs: 30, exitCode: 0 },
      { elapsedMs: 10, exitCode: 0 },
      { elapsedMs: 20, exitCode: 0 },
    ],
    { profilingEnabled: true },
  )
  assert.deepEqual(oddProfiling, {
    minMs: 10,
    medianMs: 20,
    maxMs: 30,
    standardDeviationSamples: 0,
  })

  const evenOneComparable = summarizeTestProfileTiming(
    [
      { elapsedMs: 40, exitCode: 1 },
      { elapsedMs: 10, exitCode: 0 },
      { elapsedMs: 30, exitCode: 1 },
      { elapsedMs: 20, exitCode: 1 },
    ],
    { profilingEnabled: false },
  )
  assert.deepEqual(evenOneComparable, {
    minMs: 10,
    medianMs: 25,
    maxMs: 40,
    standardDeviationSamples: 1,
  })

  const comparableStats = summarizeTestProfileTiming(
    [
      { elapsedMs: 10, exitCode: 0 },
      { elapsedMs: 30, exitCode: 0 },
      { elapsedMs: 50, exitCode: 1 },
    ],
    { profilingEnabled: false },
  )
  assert.equal(comparableStats.minMs, 10)
  assert.equal(comparableStats.medianMs, 30)
  assert.equal(comparableStats.maxMs, 50)
  assert.equal(comparableStats.standardDeviationSamples, 2)
  assert.ok(
    Math.abs((comparableStats.standardDeviationMs ?? 0) - Math.sqrt(200)) <
      1e-9,
  )
})

test('readTestCpuProfile validates profile structure, nodes, and samples', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prof-invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const invalidProfiles: Array<[string, unknown]> = [
    ['null.cpuprofile', null],
    [
      'empty-samples.cpuprofile',
      {
        nodes: [],
        samples: [],
        timeDeltas: [],
        startTime: 0,
        endTime: 100,
      },
    ],
    [
      'mismatched-deltas.cpuprofile',
      {
        nodes: [
          {
            id: 1,
            callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
          },
        ],
        samples: [1],
        timeDeltas: [],
        startTime: 0,
        endTime: 100,
      },
    ],
    [
      'inverted-range.cpuprofile',
      {
        nodes: [
          {
            id: 1,
            callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
          },
        ],
        samples: [1],
        timeDeltas: [10],
        startTime: 200,
        endTime: 100,
      },
    ],
  ]

  for (const [name, payload] of invalidProfiles) {
    const file = writeProfile(dir, name, payload)
    assert.throws(() => readTestCpuProfile(file), /Invalid CPU profile:/u)
  }

  const badNodeFile = writeProfile(dir, 'bad-node.cpuprofile', {
    nodes: [
      {
        id: 1.5,
        callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
      },
    ],
    samples: [1],
    timeDeltas: [10],
    startTime: 0,
    endTime: 100,
  })
  assert.throws(
    () => readTestCpuProfile(badNodeFile),
    /Invalid CPU profile node in/u,
  )

  const unknownSampleNodeFile = writeProfile(dir, 'bad-sample.cpuprofile', {
    nodes: [
      {
        id: 1,
        callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
      },
    ],
    samples: [999],
    timeDeltas: [10],
    startTime: 0,
    endTime: 100,
  })
  assert.throws(
    () => readTestCpuProfile(unknownSampleNodeFile),
    /Invalid CPU sample in/u,
  )

  const outOfRangeStartFile = writeProfile(dir, 'before-start.cpuprofile', {
    nodes: [
      {
        id: 1,
        callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
      },
    ],
    samples: [1],
    timeDeltas: [-1],
    startTime: 100,
    endTime: 200,
  })
  assert.throws(
    () => readTestCpuProfile(outOfRangeStartFile),
    /Invalid CPU sample timestamp in/u,
  )

  const outOfRangeEndFile = writeProfile(dir, 'after-end.cpuprofile', {
    nodes: [
      {
        id: 1,
        callFrame: { functionName: 'fn', url: 'a.ts', lineNumber: 0 },
      },
    ],
    samples: [1],
    timeDeltas: [101],
    startTime: 100,
    endTime: 200,
  })
  assert.throws(
    () => readTestCpuProfile(outOfRangeEndFile),
    /Invalid CPU sample timestamp in/u,
  )
})

test('readTestCpuProfile aggregates reordered samples, vitest worker evidence, and top 20 hotspots', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prof-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const nodes = [
    {
      id: 1,
      callFrame: {
        functionName: '',
        url: '/repo/test/b.test.mts',
        lineNumber: 9,
      },
    },
    {
      id: 2,
      callFrame: {
        functionName: '',
        url: '/repo/test/b.test.mts',
        lineNumber: 9,
      },
    },
    {
      id: 3,
      callFrame: {
        functionName: 'runTest',
        url: '/repo/node_modules/vitest/dist/chunks/run.123.js',
        lineNumber: 4,
      },
    },
    {
      id: 4,
      callFrame: {
        functionName: 'unused',
        url: '/repo/test/a.spec.tsx',
        lineNumber: 0,
      },
    },
  ]
  for (let index = 5; index <= 25; index += 1) {
    nodes.push({
      id: index,
      callFrame: {
        functionName: `hot${index}`,
        url: `/repo/src/mod${index}.mts`,
        lineNumber: index,
      },
    })
  }

  // startTime 1000, endTime 5000.
  // First sample starts at 1500 (500us unattributed), second drops back to 1200 (negative delta & reordered).
  const samples = [1, 2, 3, ...Array.from({ length: 21 }, (_, i) => i + 5)]
  const timeDeltas = [500, -300, 800, ...Array.from({ length: 21 }, () => 100)]

  const runnerFile = writeProfile(
    dir,
    'CPU.20261129.044100.4321.0.0001.cpuprofile',
    {
      nodes,
      samples,
      timeDeltas,
      startTime: 1000,
      endTime: 5000,
    },
  )
  const runnerReport = readTestCpuProfile(runnerFile)
  assert.equal(runnerReport.processId, 4321)
  assert.equal(runnerReport.threadId, 0)
  assert.equal(runnerReport.durationMs, 4)
  assert.equal(runnerReport.unattributedMs, 0.2)
  assert.ok(Math.abs(runnerReport.sampledMs - 3.8) < 1e-12)
  assert.equal(runnerReport.negativeDeltaCount, 1)
  assert.equal(runnerReport.reorderedSampleCount, 2)
  assert.equal(runnerReport.vitestWorkerEvidence, true)
  assert.equal(runnerReport.workerEvidence, true)
  assert.deepEqual(runnerReport.testFiles, [
    '/repo/test/a.spec.tsx',
    '/repo/test/b.test.mts',
  ])
  assert.equal(runnerReport.hotspots.length, 20)
  assert.equal(runnerReport.hotspots[0]!.functionName, 'hot25')
  assert.equal(runnerReport.hotspots[0]!.line, 26)
  assert.ok(
    runnerReport.hotspots.some(
      spot => spot.functionName === '(anonymous)' && spot.samples === 2,
    ),
  )

  const runnerWithoutTests = writeProfile(
    dir,
    'CPU.20261129.044100.4321.2.0002.cpuprofile',
    {
      nodes: [
        {
          id: 1,
          callFrame: {
            functionName: 'runOnly',
            url: '/repo/node_modules/vitest/dist/chunks/run.123.js',
            lineNumber: 0,
          },
        },
      ],
      samples: [1],
      timeDeltas: [0],
      startTime: 100,
      endTime: 100,
    },
  )
  const zeroDurationReport = readTestCpuProfile(runnerWithoutTests)
  assert.equal(zeroDurationReport.threadId, 2)
  assert.equal(zeroDurationReport.vitestWorkerEvidence, false)
  assert.equal(zeroDurationReport.workerEvidence, true)
  assert.equal(zeroDurationReport.sampledMs, 0)
  assert.equal(zeroDurationReport.hotspots[0]!.samplePercent, 0)

  const explicitWorkerFile = writeProfile(dir, 'custom.cpuprofile', {
    nodes: [
      {
        id: 1,
        callFrame: {
          functionName: 'workerInit',
          url: '/repo/node_modules/vitest/dist/chunks/init-threads.abc.js',
          lineNumber: 1,
        },
      },
    ],
    samples: [1],
    timeDeltas: [100],
    startTime: 0,
    endTime: 200,
  })
  const explicitWorkerReport = readTestCpuProfile(explicitWorkerFile)
  assert.equal(explicitWorkerReport.processId, undefined)
  assert.equal(explicitWorkerReport.threadId, undefined)
  assert.equal(explicitWorkerReport.vitestWorkerEvidence, true)
  assert.equal(explicitWorkerReport.workerEvidence, true)
})
