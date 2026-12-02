import {
  ROUTING_CATALOG_VERSION,
  ROUTING_POLICY_VERSION,
  ROUTING_PROFILE_VERSION,
} from './types.mts'
import { ROUTING_FALLBACK_DESTINATIONS } from './catalog.mts'
import type {
  EligibilityDrop,
  JudgmentChoice,
  RoutingCandidate,
  RoutingDecision,
  RoutingJudgment,
  RoutingPolicy,
} from './types.mts'

const versions = {
  catalog: ROUTING_CATALOG_VERSION,
  policy: ROUTING_POLICY_VERSION,
  profile: ROUTING_PROFILE_VERSION,
}
const PROBABILITY_SUM_TOLERANCE = 0.01

export function manualRoutingDecision(
  eligible: readonly RoutingCandidate[],
  dropped: readonly EligibilityDrop[],
  policy: RoutingPolicy,
  reason: string,
): RoutingDecision {
  return {
    mode: eligible.length === 0 ? 'no-eligible-candidate' : 'manual',
    baselineSelection: 'current',
    rolloutMode: policy.mode,
    eligible: eligible.map(candidate => candidate.id),
    fallbackDestinations: ROUTING_FALLBACK_DESTINATIONS,
    distribution: [],
    confidence: 0,
    margin: 0,
    confidenceThreshold: policy.confidenceThreshold,
    marginThreshold: policy.marginThreshold,
    dropped,
    versions,
    durationMs: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    costStatus: 'unavailable',
    explanation: reason,
  }
}

function normalizedDistribution(
  judgment: RoutingJudgment,
  eligible: readonly RoutingCandidate[],
): JudgmentChoice[] | undefined {
  const eligibleIds = new Set(eligible.map(candidate => candidate.id))
  const seen = new Set<string>()
  for (const choice of judgment.choices) {
    if (
      !eligibleIds.has(choice.id) ||
      seen.has(choice.id) ||
      !Number.isFinite(choice.probability) ||
      choice.probability < 0 ||
      choice.probability > 1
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
    seen.size !== eligibleIds.size ||
    Math.abs(total - 1) > PROBABILITY_SUM_TOLERANCE
  ) {
    return undefined
  }
  return judgment.choices
    .map(choice => ({
      __proto__: null,
      ...choice,
      probability: choice.probability / total,
    }))
    .toSorted(
      (left, right) =>
        right.probability - left.probability || left.id.localeCompare(right.id),
    )
}

export function decideRouting(
  judgment: RoutingJudgment,
  eligible: readonly RoutingCandidate[],
  dropped: readonly EligibilityDrop[],
  policy: RoutingPolicy,
): RoutingDecision {
  const distribution = normalizedDistribution(judgment, eligible) ?? []
  const confidence = judgment.confidence
  const margin =
    (distribution[0]?.probability ?? 0) - (distribution[1]?.probability ?? 0)
  const complete = distribution.length === eligible.length
  const picked =
    complete &&
    Number.isFinite(confidence) &&
    confidence >= 0 &&
    confidence <= 1 &&
    confidence >= policy.confidenceThreshold &&
    margin >= policy.marginThreshold
  return {
    mode: picked ? 'picked' : 'indeterminate',
    baselineSelection: 'current',
    rolloutMode: policy.mode,
    selected: picked ? distribution[0]!.id : undefined,
    eligible: eligible.map(candidate => candidate.id),
    fallbackDestinations: ROUTING_FALLBACK_DESTINATIONS,
    distribution,
    confidence,
    margin,
    confidenceThreshold: policy.confidenceThreshold,
    marginThreshold: policy.marginThreshold,
    dropped,
    versions,
    requestId: judgment.requestId,
    model: judgment.model,
    durationMs: judgment.durationMs,
    usage: {
      inputTokens: judgment.inputTokens,
      outputTokens: judgment.outputTokens,
    },
    estimatedCostUsd: judgment.estimatedCostUsd,
    costStatus: judgment.costStatus,
    explanation: picked
      ? `Selected ${distribution[0]!.id} from the eligible policy candidates.`
      : 'The result did not meet distribution, confidence, or margin policy.',
  }
}
