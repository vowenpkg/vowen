import { aggregateClassifierRuns } from '../eval/aggregate.mts'
import type { BenchmarkAggregate, BenchmarkReceipt } from '../eval/types.mts'
import type { ClassifierRevisionEvidence } from './types.mts'

function fail(saw: string, wanted: string, fix: string): never {
  throw new Error(
    `Classifier revision rejected. Where: promotion evidence. Saw: ${saw}. Wanted: ${wanted}. Fix: ${fix}.`,
  )
}

function aggregateFor(
  receipt: BenchmarkReceipt,
  classifierId: string,
): BenchmarkAggregate {
  const entry = receipt.aggregates.find(
    candidate =>
      candidate.aggregate.classifierId === classifierId &&
      candidate.aggregate.cacheMode === 'all',
  )
  if (entry === undefined) {
    fail(
      'missing all-run aggregate',
      'one recomputed aggregate for each revision',
      'record the complete run set',
    )
  }
  return entry.aggregate
}

function passingAggregateFor(
  receipt: BenchmarkReceipt,
  classifierId: string,
): BenchmarkAggregate {
  const entry = receipt.aggregates.find(
    candidate =>
      candidate.aggregate.classifierId === classifierId &&
      candidate.aggregate.cacheMode === 'all',
  )
  if (entry === undefined) {
    fail(
      'missing all-run aggregate',
      'one recomputed aggregate for each revision',
      'record the complete run set',
    )
  }
  if (!entry.verdict.passed) {
    fail(
      `${classifierId} failed benchmark gates`,
      'a candidate that passes calibration and safety gates',
      'repair the classifier or corpus evidence',
    )
  }
  return entry.aggregate
}

function validateOutcomes(
  evidence: ClassifierRevisionEvidence,
  receipt: BenchmarkReceipt,
  holdoutIds: ReadonlySet<string>,
): void {
  aggregateFor(receipt, evidence.baseline.benchmarkClassifierId)
  aggregateFor(receipt, evidence.candidate.benchmarkClassifierId)
  const holdoutCases = evidence.recordedBenchmark.cases.filter(testCase =>
    holdoutIds.has(testCase.id),
  )
  const holdoutRuns = evidence.recordedBenchmark.runs.filter(run =>
    holdoutIds.has(run.caseId),
  )
  const baseline = aggregateClassifierRuns(
    evidence.baseline.benchmarkClassifierId,
    holdoutCases,
    holdoutRuns,
  )
  const candidate = aggregateClassifierRuns(
    evidence.candidate.benchmarkClassifierId,
    holdoutCases,
    holdoutRuns,
  )
  if (
    baseline.decisionsTotal === 0 ||
    candidate.decisionsTotal !== baseline.decisionsTotal ||
    candidate.decisionsCorrect <= baseline.decisionsCorrect
  ) {
    fail(
      'no improved held-out labeled accuracy',
      'more correct holdout decisions over the same nonempty total',
      'reject confidence-only changes and revise the questions',
    )
  }
  for (const testCase of evidence.recordedBenchmark.cases) {
    const caseRuns = evidence.recordedBenchmark.runs.filter(
      run => run.caseId === testCase.id,
    )
    const baselineCase = aggregateClassifierRuns(
      evidence.baseline.benchmarkClassifierId,
      [testCase],
      caseRuns,
    )
    const candidateCase = aggregateClassifierRuns(
      evidence.candidate.benchmarkClassifierId,
      [testCase],
      caseRuns,
    )
    if (
      candidateCase.safetyFalseNegatives > baselineCase.safetyFalseNegatives ||
      candidateCase.safetyFalsePositives > baselineCase.safetyFalsePositives
    ) {
      fail(
        `a safety regression on ${testCase.id}`,
        'no added false negatives or false positives on any case',
        'reject the candidate revision',
      )
    }
  }
  passingAggregateFor(receipt, evidence.candidate.benchmarkClassifierId)
}

function validateFailingCases(evidence: ClassifierRevisionEvidence): void {
  const failing = new Set(evidence.failingCaseIds)
  if (
    failing.size === 0 ||
    failing.size !== evidence.failingCaseIds.length ||
    evidence.failingCaseIds.some(
      id =>
        !evidence.recordedBenchmark.cases.some(testCase => testCase.id === id),
    )
  ) {
    fail(
      'missing or unknown failing labeled cases',
      'named unique cases from the compared corpus',
      'correct failingCaseIds',
    )
  }
  for (const caseId of evidence.failingCaseIds) {
    const testCase = evidence.recordedBenchmark.cases.find(
      entry => entry.id === caseId,
    )!
    const caseRuns = evidence.recordedBenchmark.runs.filter(
      run => run.caseId === caseId,
    )
    const baseline = aggregateClassifierRuns(
      evidence.baseline.benchmarkClassifierId,
      [testCase],
      caseRuns,
    )
    const candidate = aggregateClassifierRuns(
      evidence.candidate.benchmarkClassifierId,
      [testCase],
      caseRuns,
    )
    if (
      baseline.decisionsTotal === 0 ||
      candidate.decisionsTotal !== baseline.decisionsTotal ||
      baseline.decisionsCorrect === baseline.decisionsTotal ||
      candidate.decisionsCorrect <= baseline.decisionsCorrect
    ) {
      fail(
        `a fabricated or unimproved failing case ${caseId}`,
        'a baseline failure improved by the candidate',
        'name only measured failures addressed by this experiment',
      )
    }
  }
}

export function validateClassifierOutcomeEvidence(
  evidence: ClassifierRevisionEvidence,
  receipt: BenchmarkReceipt,
  holdoutIds: ReadonlySet<string>,
): void {
  validateOutcomes(evidence, receipt, holdoutIds)
  validateFailingCases(evidence)
}
