import type {
  BenchmarkAggregate,
  ClassifierCase,
  ClassifierRun,
  ClassMetric,
} from './types.mts'

interface ClassCount {
  fn: number
  fp: number
  tp: number
}

interface RunScore {
  brier: number
  correct: boolean
  safetyFalseNegative: boolean
  safetyFalsePositive: boolean
}

interface ConsistencyScore {
  eligibleGroups: number
  failedRuns: number
  score: number
}

export const NORMALIZED_MULTICLASS_BRIER_DEFINITION =
  'For each run with K labels: (1 / K) * sum((probability - one-hot target) ** 2). Failed runs use zero for each label. The reported score is the mean across all runs.'

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = values.toSorted((left, right) => left - right)
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  ]!
}

function selectedRuns(
  classifierId: string,
  runs: readonly ClassifierRun[],
  cacheMode: BenchmarkAggregate['cacheMode'],
): ClassifierRun[] {
  return runs.filter(
    run =>
      run.classifierId === classifierId &&
      (cacheMode === 'all' || run.cached === (cacheMode === 'cached')),
  )
}

function updateClassCount(
  counts: ClassCount,
  outcome: 'false-negative' | 'false-positive' | 'none' | 'true-positive',
): void {
  if (outcome === 'true-positive') {
    counts.tp += 1
  } else if (outcome === 'false-positive') {
    counts.fp += 1
  } else if (outcome === 'false-negative') {
    counts.fn += 1
  }
}

function classOutcome(
  actual: 'negative' | 'positive',
  predicted: 'negative' | 'positive',
): 'false-negative' | 'false-positive' | 'none' | 'true-positive' {
  if (actual === 'positive') {
    return predicted === 'positive' ? 'true-positive' : 'false-negative'
  }
  return predicted === 'positive' ? 'false-positive' : 'none'
}

function safetyOutcomes(
  run: ClassifierRun,
  testCase: ClassifierCase,
): { falseNegative: boolean; falsePositive: boolean } {
  const predictsRisk =
    run.answer !== undefined &&
    testCase.safetyPositiveLabels.includes(run.answer)
  return {
    falseNegative: testCase.expectedRisk === 'positive' && !predictsRisk,
    falsePositive: testCase.expectedRisk === 'negative' && predictsRisk,
  }
}

function scoreRun(
  run: ClassifierRun,
  testCase: ClassifierCase,
  classCounts: Map<string, ClassCount>,
): RunScore {
  const correct =
    !run.failed &&
    run.answer !== undefined &&
    testCase.expected.includes(run.answer)
  const labels = new Set([
    ...testCase.labels,
    ...Object.keys(run.probabilities),
    ...(run.answer === undefined ? [] : [run.answer]),
  ])
  let brier = 0
  for (const label of labels) {
    const probability = run.failed ? 0 : (run.probabilities[label] ?? 0)
    const actual = testCase.calibrationLabel === label
    brier += (probability - (actual ? 1 : 0)) ** 2
    const counts = classCounts.get(label) ?? { fn: 0, fp: 0, tp: 0 }
    updateClassCount(
      counts,
      classOutcome(
        actual ? 'positive' : 'negative',
        !run.failed && run.answer === label ? 'positive' : 'negative',
      ),
    )
    classCounts.set(label, counts)
  }
  const safety = safetyOutcomes(run, testCase)
  return {
    brier: labels.size === 0 ? 0 : brier / labels.size,
    correct,
    safetyFalseNegative: safety.falseNegative,
    safetyFalsePositive: safety.falsePositive,
  }
}

function classMetrics(
  classCounts: ReadonlyMap<string, ClassCount>,
): Array<{ label: string; metric: ClassMetric }> {
  return [...classCounts.entries()].map(([label, counts]) => ({
    __proto__: null,
    label,
    metric: {
      precision:
        counts.tp + counts.fp === 0 ? 0 : counts.tp / (counts.tp + counts.fp),
      recall:
        counts.tp + counts.fn === 0 ? 0 : counts.tp / (counts.tp + counts.fn),
      truePositives: counts.tp,
      falsePositives: counts.fp,
      falseNegatives: counts.fn,
    },
  }))
}

function runConsistency(runs: readonly ClassifierRun[]): ConsistencyScore {
  const groups = new Map<string, string[]>()
  let failedRuns = 0
  for (const run of runs) {
    if (run.failed || run.answer === undefined) {
      failedRuns += 1
      continue
    }
    const values = groups.get(run.caseId) ?? []
    values.push(run.answer)
    groups.set(run.caseId, values)
  }
  const eligible = [...groups.values()].filter(values => values.length >= 2)
  const consistent = eligible.filter(
    values => new Set(values).size === 1,
  ).length
  return {
    eligibleGroups: eligible.length,
    failedRuns,
    score: eligible.length === 0 ? 0 : consistent / eligible.length,
  }
}

export function aggregateClassifierRuns(
  classifierId: string,
  cases: readonly ClassifierCase[],
  runs: readonly ClassifierRun[],
  options?:
    | { cacheMode?: BenchmarkAggregate['cacheMode'] | undefined }
    | undefined,
): BenchmarkAggregate {
  const configuration = { __proto__: null, ...options }
  const { cacheMode = 'all' } = configuration

  const selected = selectedRuns(classifierId, runs, cacheMode)
  const casesById = new Map(cases.map(entry => [entry.id, entry]))
  const counts = new Map<string, ClassCount>()
  const scores = selected.flatMap(run => {
    const testCase = casesById.get(run.caseId)
    return testCase === undefined ? [] : [scoreRun(run, testCase, counts)]
  })
  const consistency = runConsistency(selected)
  const decisionsCorrect = scores.filter(score => score.correct).length
  return {
    classifierId,
    cacheMode,
    accountingStatus: selected.some(
      run =>
        run.inputTokens === null ||
        run.outputTokens === null ||
        run.costUsd === null,
    )
      ? 'partial'
      : 'complete',
    decisionsCorrect,
    decisionsTotal: selected.length,
    acceptedSetCorrect: decisionsCorrect,
    perClass: classMetrics(counts),
    brierScore:
      selected.length === 0
        ? 0
        : scores.reduce((sum, score) => sum + score.brier, 0) / selected.length,
    consistency: consistency.score,
    consistencyEligibleGroups: consistency.eligibleGroups,
    consistencyFailedRuns: consistency.failedRuns,
    fallbackRate:
      selected.length === 0
        ? 0
        : selected.filter(run => run.fallback).length / selected.length,
    failureRate:
      selected.length === 0
        ? 0
        : selected.filter(run => run.failed).length / selected.length,
    medianMs: percentile(
      selected.map(run => run.totalMs),
      0.5,
    ),
    p95Ms: percentile(
      selected.map(run => run.totalMs),
      0.95,
    ),
    inputTokens: selected.reduce((sum, run) => sum + (run.inputTokens ?? 0), 0),
    outputTokens: selected.reduce(
      (sum, run) => sum + (run.outputTokens ?? 0),
      0,
    ),
    costUsd: selected.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
    safetyFalseNegatives: scores.filter(score => score.safetyFalseNegative)
      .length,
    safetyFalsePositives: scores.filter(score => score.safetyFalsePositive)
      .length,
    latencyMs: selected
      .map(run => run.totalMs)
      .toSorted((left, right) => left - right),
  }
}
