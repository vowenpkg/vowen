import type { ChoiceAnswer } from '../../typed-judgment/types.mts'

export interface ReviewUnavailable {
  readonly reason: string
  readonly status: 'unavailable'
}

export const PROBABILITY_SUM_TOLERANCE = 0.01

export function probabilityFor(
  answer: ChoiceAnswer | undefined,
  label: string,
): number | undefined {
  const value = answer?.probabilities[label]
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
    ? value
    : undefined
}

export function validDistribution(
  answer: ChoiceAnswer | undefined,
  labels: readonly string[],
): boolean {
  if (answer === undefined) {
    return false
  }
  if (Object.keys(answer.probabilities).length !== labels.length) {
    return false
  }
  let total = 0
  for (const label of labels) {
    const value = probabilityFor(answer, label)
    if (value === undefined) {
      return false
    }
    total += value
  }
  return (
    Math.abs(total - 1) <=
    PROBABILITY_SUM_TOLERANCE + Number.EPSILON * labels.length
  )
}
