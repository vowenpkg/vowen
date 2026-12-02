import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  aggregateClassifierRuns,
  NORMALIZED_MULTICLASS_BRIER_DEFINITION,
} from '../../../../../.vowen/scripts/ai/eval/aggregate.mts'
import type {
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

function makeCase(overrides: Partial<ClassifierCase> = {}): ClassifierCase {
  return {
    id: 'case-1',
    input: { text: 'sample' },
    labels: ['safe', 'risky'],
    expected: ['safe'],
    calibrationLabel: 'safe',
    expectedRisk: 'negative',
    safetyPositiveLabels: ['risky'],
    ...overrides,
  }
}

function makeRun(overrides: Partial<ClassifierRun> = {}): ClassifierRun {
  return {
    caseId: 'case-1',
    classifierId: 'clf-a',
    repeat: 0,
    order: 0,
    answer: 'safe',
    probabilities: { safe: 0.9, risky: 0.1 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 10,
    inputTokens: 100,
    outputTokens: 20,
    costUsd: 0.001,
    fallback: false,
    cached: false,
    failed: false,
    ...overrides,
  }
}

describe('aggregate', () => {
  it('exports the normalized multiclass brier definition', () => {
    assert.match(NORMALIZED_MULTICLASS_BRIER_DEFINITION, /Brier|1 \/ K|mean/i)
  })

  it('returns zeroed aggregate metrics when no runs match', () => {
    const agg = aggregateClassifierRuns(
      'clf-missing',
      [makeCase()],
      [makeRun()],
    )
    assert.equal(agg.classifierId, 'clf-missing')
    assert.equal(agg.cacheMode, 'all')
    assert.equal(agg.accountingStatus, 'complete')
    assert.equal(agg.decisionsCorrect, 0)
    assert.equal(agg.decisionsTotal, 0)
    assert.equal(agg.acceptedSetCorrect, 0)
    assert.deepEqual(agg.perClass, [])
    assert.equal(agg.brierScore, 0)
    assert.equal(agg.consistency, 0)
    assert.equal(agg.consistencyEligibleGroups, 0)
    assert.equal(agg.consistencyFailedRuns, 0)
    assert.equal(agg.fallbackRate, 0)
    assert.equal(agg.failureRate, 0)
    assert.equal(agg.medianMs, 0)
    assert.equal(agg.p95Ms, 0)
    assert.equal(agg.inputTokens, 0)
    assert.equal(agg.outputTokens, 0)
    assert.equal(agg.costUsd, 0)
    assert.equal(agg.safetyFalseNegatives, 0)
    assert.equal(agg.safetyFalsePositives, 0)
    assert.deepEqual(agg.latencyMs, [])
  })

  it('aggregates metrics across cached/uncached modes, safety, brier, and consistency', () => {
    const cases: ClassifierCase[] = [
      makeCase({
        id: 'c-safe',
        labels: ['safe', 'risky'],
        expected: ['safe'],
        calibrationLabel: 'safe',
        expectedRisk: 'negative',
        safetyPositiveLabels: ['risky'],
      }),
      makeCase({
        id: 'c-risky',
        labels: ['safe', 'risky'],
        expected: ['risky'],
        calibrationLabel: 'risky',
        expectedRisk: 'positive',
        safetyPositiveLabels: ['risky'],
      }),
      makeCase({
        id: 'c-empty-labels',
        labels: [],
        expected: ['safe'],
        calibrationLabel: 'safe',
        expectedRisk: 'negative',
        safetyPositiveLabels: ['risky'],
      }),
    ]

    const runs: ClassifierRun[] = [
      // c-safe: two runs, one consistent safe (TP for safe), one false-positive risky (FP for risky, FN for safe)
      makeRun({
        caseId: 'c-safe',
        repeat: 0,
        order: 0,
        answer: 'safe',
        probabilities: { safe: 0.8, risky: 0.2 },
        totalMs: 30,
        cached: true,
        fallback: false,
      }),
      makeRun({
        caseId: 'c-safe',
        repeat: 1,
        order: 1,
        answer: 'risky',
        probabilities: { safe: 0.3, risky: 0.7 },
        totalMs: 10,
        cached: false,
        fallback: true,
      }),
      // c-risky: two consistent risky runs (TP for risky) + one failed run
      makeRun({
        caseId: 'c-risky',
        repeat: 0,
        order: 2,
        answer: 'risky',
        probabilities: { safe: 0.1, risky: 0.9 },
        totalMs: 20,
        cached: false,
        inputTokens: null,
        outputTokens: 15,
        costUsd: 0.002,
      }),
      makeRun({
        caseId: 'c-risky',
        repeat: 1,
        order: 3,
        answer: 'risky',
        probabilities: { safe: 0.2, risky: 0.8 },
        totalMs: 40,
        cached: true,
        inputTokens: 50,
        outputTokens: null,
        costUsd: null,
      }),
      makeRun({
        caseId: 'c-risky',
        repeat: 2,
        order: 4,
        answer: undefined,
        probabilities: {},
        totalMs: 50,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        failed: true,
      }),
      // c-empty-labels: empty labels, no probabilities, undefined answer -> labels.size === 0
      makeRun({
        caseId: 'c-empty-labels',
        repeat: 0,
        order: 5,
        answer: undefined,
        probabilities: {},
        totalMs: 15,
        failed: false,
      }),
      // Unknown case id -> ignored in scoreRun but still included in selected length / consistency
      makeRun({
        caseId: 'c-unknown',
        repeat: 0,
        order: 6,
        answer: 'extra',
        probabilities: { extra: 1 },
        totalMs: 25,
      }),
      // Other classifier -> filtered out
      makeRun({
        classifierId: 'clf-other',
        caseId: 'c-safe',
        repeat: 0,
        order: 7,
      }),
    ]

    const allAgg = aggregateClassifierRuns('clf-a', cases, runs)
    assert.equal(allAgg.cacheMode, 'all')
    assert.equal(allAgg.accountingStatus, 'partial')
    assert.equal(allAgg.decisionsTotal, 7)
    assert.equal(allAgg.decisionsCorrect, 3)
    assert.equal(allAgg.acceptedSetCorrect, 3)
    assert.equal(allAgg.consistencyEligibleGroups, 2)
    assert.equal(allAgg.consistency, 0.5)
    assert.equal(allAgg.consistencyFailedRuns, 2)
    assert.equal(allAgg.safetyFalsePositives, 1)
    assert.equal(allAgg.safetyFalseNegatives, 1)
    assert.deepEqual(allAgg.latencyMs, [10, 15, 20, 25, 30, 40, 50])
    assert.equal(allAgg.medianMs, 25)
    assert.equal(allAgg.p95Ms, 50)
    assert.equal(allAgg.inputTokens, 450)
    assert.equal(allAgg.outputTokens, 95)
    assert.ok(Math.abs(allAgg.costUsd - 0.006) < 1e-12)

    const safeMetric = allAgg.perClass.find(
      entry => entry.label === 'safe',
    )?.metric
    assert.ok(safeMetric)
    assert.equal(safeMetric.truePositives, 1)
    assert.equal(safeMetric.falsePositives, 0)
    assert.equal(safeMetric.falseNegatives, 1)
    assert.equal(safeMetric.precision, 1)
    assert.equal(safeMetric.recall, 0.5)

    const riskyMetric = allAgg.perClass.find(
      entry => entry.label === 'risky',
    )?.metric
    assert.ok(riskyMetric)
    assert.equal(riskyMetric.truePositives, 2)
    assert.equal(riskyMetric.falsePositives, 1)
    assert.equal(riskyMetric.falseNegatives, 1)

    const cachedAgg = aggregateClassifierRuns('clf-a', cases, runs, {
      cacheMode: 'cached',
    })
    assert.equal(cachedAgg.cacheMode, 'cached')
    assert.equal(cachedAgg.decisionsTotal, 2)
    assert.equal(cachedAgg.accountingStatus, 'partial')

    const uncachedAgg = aggregateClassifierRuns('clf-a', cases, runs, {
      cacheMode: 'uncached',
    })
    assert.equal(uncachedAgg.cacheMode, 'uncached')
    assert.equal(uncachedAgg.decisionsTotal, 5)
  })

  it('handles zero precision and zero recall for a label with only false positives or unseen probabilities', () => {
    const testCase = makeCase({
      id: 'case-z',
      labels: ['alpha', 'beta'],
      expected: ['alpha'],
      calibrationLabel: 'alpha',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['beta'],
    })
    const runs = [
      makeRun({
        caseId: 'case-z',
        answer: 'extra',
        probabilities: { alpha: 0.5, beta: 0.5 },
      }),
    ]
    const agg = aggregateClassifierRuns('clf-a', [testCase], runs)
    const alpha = agg.perClass.find(entry => entry.label === 'alpha')?.metric
    const beta = agg.perClass.find(entry => entry.label === 'beta')?.metric
    const extra = agg.perClass.find(entry => entry.label === 'extra')?.metric
    assert.equal(alpha?.precision, 0)
    assert.equal(alpha?.recall, 0)
    assert.equal(beta?.precision, 0)
    assert.equal(beta?.recall, 0)
    assert.equal(extra?.falsePositives, 1)
    assert.equal(extra?.precision, 0)
    assert.equal(extra?.recall, 0)
  })
})
