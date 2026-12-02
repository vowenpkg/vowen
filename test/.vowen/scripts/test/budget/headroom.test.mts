import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONSERVATIVE_HEADROOM_CRITICAL_VALUE,
  HEADROOM_ASSUMPTIONS,
  MINIMUM_HEADROOM_RUNS,
  assessTestBudgetHeadroom,
  calculateTestBudgetHeadroom,
} from '../../../../../.vowen/scripts/test/budget/headroom.mts'

const SHA1 = '0123456789abcdef0123456789abcdef01234567'
const SHA256 =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

function makeRuntime() {
  return {
    executable: '/usr/local/bin/node',
    node: 'v22.0.0',
    v8: '12.4.0',
    platform: 'darwin',
    arch: 'arm64',
  }
}

function makeRun(
  index: number,
  elapsedMs: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    exitCode: 0,
    childExitCode: 0,
    childSignal: null,
    profilingArguments: [],
    profilingNodeOptions: [],
    profilingPreload: undefined,
    profiles: [],
    workerProfiles: 0,
    vitestWorkerProfiles: 0,
    diagnostics: [],
    executedCommand: ['/usr/local/bin/node', 'test.mts'],
    runtime: makeRuntime(),
    directory: `run-${index + 1}`,
    elapsedMs,
    ...overrides,
  }
}

function makeValidReport(
  durations: readonly number[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    diagnostic: true,
    gateEvidence: false,
    version: 2,
    mode: 'timing',
    profilingEnabled: false,
    timingScope: 'command-wall-time',
    exitCode: 0,
    revision: SHA1,
    worktreeDirty: false,
    sourceStateBefore: {
      complete: true,
      revision: SHA1,
      digest: 'digest-1',
    },
    sourceStateAfter: {
      complete: true,
      revision: SHA1,
      digest: 'digest-1',
    },
    requestedCommand: ['node', 'test.mts'],
    cwd: '/repo',
    requestedRuns: durations.length,
    runtime: makeRuntime(),
    runs: durations.map((ms, index) => makeRun(index, ms)),
    ...overrides,
  }
}

test('calculateTestBudgetHeadroom handles invalid inputs, overflow, and valid samples', () => {
  assert.equal(
    calculateTestBudgetHeadroom([10, 10, 10, 10, 10, 10, 10, 10, 10], 100),
    undefined,
  )
  assert.equal(
    calculateTestBudgetHeadroom(Array(MINIMUM_HEADROOM_RUNS).fill(10), 0),
    undefined,
  )
  assert.equal(
    calculateTestBudgetHeadroom(
      Array(MINIMUM_HEADROOM_RUNS).fill(10),
      Number.POSITIVE_INFINITY,
    ),
    undefined,
  )
  assert.equal(
    calculateTestBudgetHeadroom([10, 10, 10, 10, 10, 10, 10, 10, 10, 0], 100),
    undefined,
  )
  assert.equal(
    calculateTestBudgetHeadroom(
      [10, 10, 10, 10, 10, 10, 10, 10, 10, Number.NaN],
      100,
    ),
    undefined,
  )

  const overflowSamples = Array.from({ length: 10 }, (_, index) =>
    index % 2 === 0 ? Number.MAX_VALUE : 1,
  )
  assert.equal(
    calculateTestBudgetHeadroom(overflowSamples, Number.MAX_VALUE),
    undefined,
  )

  const stats = calculateTestBudgetHeadroom(
    [100, 102, 98, 101, 99, 100, 103, 97, 100, 100],
    200,
  )
  assert.ok(stats)
  assert.equal(Object.getPrototypeOf(stats), null)
  assert.equal(
    stats.conservativeCriticalValue,
    CONSERVATIVE_HEADROOM_CRITICAL_VALUE,
  )
  assert.equal(stats.sampleCount, 10)
  assert.equal(stats.meanMs, 100)
  assert.equal(stats.observedMaxMs, 103)
  assert.ok(stats.sampleStandardDeviationMs > 0)
  assert.ok(stats.predictionUpperMs > 100)
  assert.equal(stats.marginMs, 200 - stats.predictionUpperMs)
})

test('assessTestBudgetHeadroom returns estimated-headroom and measured-risk assessments', () => {
  const healthy = assessTestBudgetHeadroom(
    makeValidReport([100, 101, 99, 100, 102, 98, 100, 101, 99, 100]),
    500,
  )
  assert.equal(Object.getPrototypeOf(healthy), null)
  assert.equal(healthy.status, 'estimated-headroom')
  assert.equal(healthy.exitCode, 0)
  assert.equal(healthy.gateEvidence, false)
  assert.equal(healthy.nominalPredictionCoverage, 0.95)
  assert.equal(healthy.timingScope, 'command-wall-time')
  assert.equal(healthy.assumptions, HEADROOM_ASSUMPTIONS)
  assert.equal(healthy.sourceExitCode, 0)
  assert.equal(healthy.recordedRunCount, 10)
  assert.deepEqual(healthy.issues, [])
  assert.ok(healthy.statistics)

  // SHA-256 revision, non-node command, undefined childSignal & vitestWorkerProfiles & run.runtime.
  const sha256Durations = Array(10).fill(50) as number[]
  const sha256Report = makeValidReport(sha256Durations, {
    revision: SHA256,
    sourceStateBefore: { complete: true, revision: SHA256, digest: 'd2' },
    sourceStateAfter: { complete: true, revision: SHA256, digest: 'd2' },
    requestedCommand: ['pnpm', 'test'],
    runs: sha256Durations.map((ms, index) =>
      makeRun(index, ms, {
        childSignal: undefined,
        vitestWorkerProfiles: undefined,
        runtime: undefined,
        executedCommand: ['pnpm', 'test'],
      }),
    ),
  })
  const sha256Result = assessTestBudgetHeadroom(sha256Report, 100)
  assert.equal(sha256Result.status, 'estimated-headroom')
  assert.equal(sha256Result.exitCode, 0)

  // Trigger measured-risk via predictionUpperMs >= budgetMs while observedMaxMs < budgetMs.
  const tightBudget = assessTestBudgetHeadroom(
    makeValidReport([80, 100, 80, 100, 80, 100, 80, 100, 80, 100]),
    105,
  )
  assert.equal(tightBudget.status, 'measured-risk')
  assert.equal(tightBudget.exitCode, 1)

  // Trigger measured-risk via observedMaxMs >= budgetMs while predictionUpperMs < budgetMs.
  const outlierDurations = [...(Array(50).fill(10) as number[]), 100]
  const outlierResult = assessTestBudgetHeadroom(
    makeValidReport(outlierDurations),
    90,
  )
  assert.equal(outlierResult.status, 'measured-risk')
  assert.equal(outlierResult.exitCode, 1)
  assert.ok(outlierResult.statistics!.predictionUpperMs < 90)
  assert.equal(outlierResult.statistics!.observedMaxMs, 100)
})

test('assessTestBudgetHeadroom collects insufficient-evidence issues across all report checks', () => {
  const nonObject = assessTestBudgetHeadroom('not-an-object', 0)
  assert.equal(nonObject.status, 'insufficient-evidence')
  assert.equal(nonObject.exitCode, 2)
  assert.equal(nonObject.sourceExitCode, undefined)
  assert.equal(nonObject.statistics, undefined)
  assert.ok(
    nonObject.issues.includes('Supply a positive command wall-time budget.'),
  )
  assert.ok(
    nonObject.issues.includes(
      'The report lacks the runtime identity used for its runs.',
    ),
  )

  const invalidReport = makeValidReport(Array(9).fill(10), {
    diagnostic: false,
    version: 1,
    exitCode: 1,
    worktreeDirty: true,
    revision: 'bad',
    sourceStateBefore: { complete: true, revision: SHA1, digest: '' },
    sourceStateAfter: { complete: false, revision: SHA1, digest: 'other' },
    requestedCommand: ['node', 'a\0b'],
    cwd: '',
    requestedRuns: 10,
    runs: [
      'not-a-run',
      makeRun(0, -5, {
        exitCode: 1,
        childExitCode: 2,
        childSignal: 'SIGTERM',
        profilingArguments: ['--cpu-prof'],
        vitestWorkerProfiles: 1,
        executedCommand: ['node', 'other.mts'],
        runtime: { ...makeRuntime(), arch: 'x64' },
        directory: '',
      }),
      makeRun(1, 20, { directory: './dup' }),
      makeRun(2, 20, { directory: 'dup' }),
    ],
  })
  const invalid = assessTestBudgetHeadroom(invalidReport, 500)
  assert.equal(invalid.status, 'insufficient-evidence')
  assert.equal(invalid.exitCode, 2)
  assert.equal(invalid.sourceExitCode, 1)
  assert.ok(
    invalid.issues.includes(
      'Use a diagnostic report from the vowen test profiler.',
    ),
  )
  assert.ok(
    invalid.issues.includes(
      'Headroom requires unprofiled timings of the whole requested command.',
    ),
  )
  assert.ok(
    invalid.issues.some(issue => issue.startsWith('The collection exited 1.')),
  )
  assert.ok(
    invalid.issues.includes(
      'Source identity must be complete and unchanged. The collector requires a clean known Git revision.',
    ),
  )
  assert.ok(
    invalid.issues.includes(
      'The recorded Git identity must agree with the complete clean source state.',
    ),
  )
  assert.ok(
    invalid.issues.includes(
      'The report must identify its requested command and working directory.',
    ),
  )
  assert.ok(invalid.issues.includes('Run 1 is not a run record.'))
  assert.ok(
    invalid.issues.some(issue =>
      issue.startsWith('Run 2 did not complete successfully:'),
    ),
  )
  assert.ok(
    invalid.issues.includes(
      'Run 2 contains profiling or incomplete-run diagnostics.',
    ),
  )
  assert.ok(
    invalid.issues.includes(
      'Run 2 did not execute the same requested command.',
    ),
  )
  assert.ok(invalid.issues.includes('Run 2 records a different runtime.'))
  assert.ok(invalid.issues.includes('Run 2 has no unique artifact directory.'))
  assert.ok(
    invalid.issues.includes(
      'Run 2 has no finite positive full-command duration.',
    ),
  )
  assert.ok(
    invalid.issues.includes(
      "Run 4 repeats an earlier run's artifact directory.",
    ),
  )

  const overflowReport = makeValidReport(
    Array.from({ length: 10 }, (_, index) =>
      index % 2 === 0 ? Number.MAX_VALUE : 1,
    ),
  )
  const overflowAssessment = assessTestBudgetHeadroom(
    overflowReport,
    Number.MAX_VALUE,
  )
  assert.equal(overflowAssessment.status, 'insufficient-evidence')
  assert.equal(overflowAssessment.exitCode, 2)
  assert.deepEqual(overflowAssessment.issues, [
    'The observed durations cannot produce finite prediction statistics.',
  ])
})
