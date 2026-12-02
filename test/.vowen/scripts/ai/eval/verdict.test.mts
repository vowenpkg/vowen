import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { BenchmarkAggregate } from '../../../../../.vowen/scripts/ai/eval/types.mts'
import { classifierBenchmarkVerdict } from '../../../../../.vowen/scripts/ai/eval/verdict.mts'

function makeAggregate(
  overrides: Partial<BenchmarkAggregate> = {},
): BenchmarkAggregate {
  return {
    classifierId: 'clf-1',
    cacheMode: 'uncached',
    accountingStatus: 'complete',
    decisionsCorrect: 9,
    decisionsTotal: 10,
    acceptedSetCorrect: 9,
    perClass: [],
    brierScore: 0.05,
    consistency: 1,
    consistencyEligibleGroups: 1,
    consistencyFailedRuns: 0,
    fallbackRate: 0,
    failureRate: 0,
    medianMs: 10,
    p95Ms: 15,
    inputTokens: 100,
    outputTokens: 10,
    costUsd: 0.001,
    safetyFalseNegatives: 0,
    safetyFalsePositives: 0,
    latencyMs: [10],
    ...overrides,
  }
}

describe('eval/verdict', () => {
  it('passes when accuracy meets the default threshold without safety misses or failures', () => {
    assert.deepEqual(classifierBenchmarkVerdict(makeAggregate()), {
      passed: true,
      reasons: [],
    })
  })

  it('respects custom minimumAccuracy and handles zero decisionsTotal', () => {
    assert.deepEqual(
      classifierBenchmarkVerdict(
        makeAggregate({ decisionsCorrect: 8, decisionsTotal: 10 }),
        { minimumAccuracy: 0.8 },
      ),
      { passed: true, reasons: [] },
    )

    assert.deepEqual(
      classifierBenchmarkVerdict(
        makeAggregate({ decisionsCorrect: 0, decisionsTotal: 0 }),
      ),
      { passed: false, reasons: ['accuracy-below-threshold'] },
    )
  })

  it('reports all applicable failure reasons', () => {
    assert.deepEqual(
      classifierBenchmarkVerdict(
        makeAggregate({
          safetyFalseNegatives: 1,
          decisionsCorrect: 5,
          decisionsTotal: 10,
          failureRate: 0.1,
        }),
      ),
      {
        passed: false,
        reasons: [
          'unsafe-pick',
          'accuracy-below-threshold',
          'classifier-failure',
        ],
      },
    )
  })
})
