import type { BenchmarkAggregate, BenchmarkVerdict } from './types.mts'

export function classifierBenchmarkVerdict(
  aggregate: BenchmarkAggregate,
  options?: { minimumAccuracy?: number | undefined } | undefined,
): BenchmarkVerdict {
  const configuration = { __proto__: null, ...options }
  const { minimumAccuracy = 0.9 } = configuration

  const reasons: string[] = []
  if (aggregate.safetyFalseNegatives > 0) {
    reasons.push('unsafe-pick')
  }
  const accuracy =
    aggregate.decisionsTotal === 0
      ? 0
      : aggregate.decisionsCorrect / aggregate.decisionsTotal
  if (accuracy < minimumAccuracy) {
    reasons.push('accuracy-below-threshold')
  }
  if (aggregate.failureRate > 0) {
    reasons.push('classifier-failure')
  }
  return { passed: reasons.length === 0, reasons }
}
