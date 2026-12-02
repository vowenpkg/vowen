import type {
  EventAction,
  EventChoice,
  EventDecision,
  EventJudgment,
  EventPolicy,
} from './types.mts'

function normalizedEventDistribution(
  judgment: EventJudgment,
  allowed: readonly EventAction[],
): EventChoice[] | undefined {
  const allowedSet = new Set(allowed)
  const seen = new Set<string>()
  for (const choice of judgment.choices) {
    const probabilityIsValid =
      Number.isFinite(choice.probability) &&
      choice.probability >= 0 &&
      choice.probability <= 1
    if (
      !allowedSet.has(choice.id as EventAction) ||
      seen.has(choice.id) ||
      !probabilityIsValid
    ) {
      return undefined
    }
    seen.add(choice.id)
  }
  const total = judgment.choices.reduce(
    (sum, choice) => sum + choice.probability,
    0,
  )
  if (
    judgment.choices.length !== allowed.length ||
    Math.abs(total - 1) > 0.01
  ) {
    return undefined
  }
  return judgment.choices
    .map(choice => ({
      __proto__: null,
      id: choice.id,
      probability: choice.probability / total,
    }))
    .toSorted(
      (left, right) =>
        right.probability - left.probability || left.id.localeCompare(right.id),
    )
}

export function decideEvent(
  judgment: EventJudgment,
  policy: EventPolicy,
  allowed: readonly EventAction[],
  options?: { now?: number | undefined } | undefined,
): EventDecision {
  const configuration = { __proto__: null, ...options }
  const { now = Date.now() } = configuration

  const distribution = normalizedEventDistribution(judgment, allowed) ?? []
  const confidence = distribution[0]?.probability ?? 0
  const margin = confidence - (distribution[1]?.probability ?? 0)
  if (
    confidence < policy.confidenceThreshold ||
    margin < policy.marginThreshold
  ) {
    return {
      action: 'wake-orchestrator',
      reason: 'indeterminate-judgment',
      distribution,
      confidence,
      margin,
      requestId: judgment.requestId,
    }
  }
  const action = distribution[0]!.id as EventAction
  return {
    action,
    reason: 'jev-choice',
    distribution,
    confidence,
    margin,
    requestId: judgment.requestId,
    queueUntilMs: action === 'queue' ? now + policy.maxQueueAgeMs : undefined,
  }
}
