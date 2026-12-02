import { ROUTING_CAPABILITIES } from './catalog.mts'
import type {
  EligibilityDrop,
  HarnessAvailability,
  ModelAvailability,
  RoutingAvailability,
  RoutingCandidate,
  RoutingContext,
  RoutingDuration,
  RoutingPolicy,
  TaskDescriptor,
} from './types.mts'

export const ROUTING_CONTEXT_MINIMUM_TOKENS: Readonly<
  Record<RoutingContext, number>
> = {
  large: 512_000,
  medium: 128_000,
  small: 0,
}

const DURATION_RANK: Readonly<Record<RoutingDuration, number>> = {
  long: 3,
  medium: 2,
  short: 1,
}

function availabilityReasons(
  harness: HarnessAvailability | undefined,
  model: ModelAvailability | undefined,
  policy: RoutingPolicy,
): string[] {
  const reasons: string[] = []
  if (!harness?.installed) {
    reasons.push('harness-unavailable')
  }
  if (!harness?.authenticated) {
    reasons.push('harness-unauthenticated')
  }
  if (!model?.available) {
    reasons.push('model-unavailable')
  }
  if (policy.requireSoaked && model?.soaked !== true) {
    reasons.push('model-unsoaked')
  }
  return reasons
}

function accessReasons(
  harness: HarnessAvailability | undefined,
  task: TaskDescriptor,
  policy: RoutingPolicy,
): string[] {
  const reasons: string[] = []
  if (task.access === 'write' && !policy.allowWrite) {
    reasons.push('write-denied')
  }
  if (task.network === 'required' && !policy.allowNetwork) {
    reasons.push('network-denied')
  }
  if (
    (task.network === 'forbidden' || task.network === 'required') &&
    harness?.networkAccess === undefined
  ) {
    reasons.push('network-access-unknown')
  } else if (
    task.network === 'forbidden' &&
    harness?.networkAccess === 'required'
  ) {
    reasons.push('network-forbidden')
  } else if (task.network === 'required' && harness?.networkAccess === 'none') {
    reasons.push('network-unavailable')
  }
  return reasons
}

function separationReasons(
  harness: HarnessAvailability | undefined,
  task: TaskDescriptor,
  policy: RoutingPolicy,
): string[] {
  const reasons: string[] = []
  if (policy.requireIsolation && harness?.isolation !== true) {
    reasons.push('isolation-required')
  }
  const independent =
    task.independentAuthorship || policy.requireIndependentReview
  if (independent && harness?.independentReview !== true) {
    reasons.push('independent-review-required')
  }
  if (
    independent &&
    harness?.capabilities?.includes('write') &&
    harness.isolation !== true
  ) {
    reasons.push('independent-write-not-isolated')
  }
  return reasons
}

function costReasons(
  model: ModelAvailability | undefined,
  policy: RoutingPolicy,
): string[] {
  const reasons: string[] = []
  const maxCost = policy.maxInputCostPerMtok
  if (maxCost !== undefined) {
    if (model?.inputCostPerMtok === undefined) {
      reasons.push('cost-unknown')
    } else if (model.inputCostPerMtok > maxCost) {
      reasons.push('cost-denied')
    }
  }
  return reasons
}

function concurrencyReasons(
  harness: HarnessAvailability | undefined,
  policy: RoutingPolicy,
): string[] {
  const reasons: string[] = []
  if (policy.requireConcurrencyCapacity) {
    const active = harness?.activeRuns
    const limit = harness?.concurrencyLimit
    if (
      active === undefined ||
      limit === undefined ||
      !Number.isSafeInteger(active) ||
      !Number.isSafeInteger(limit) ||
      active < 0 ||
      limit < 1
    ) {
      reasons.push('concurrency-unknown')
    } else if (active >= limit) {
      reasons.push('concurrency-exhausted')
    }
  }
  return reasons
}

function policyReasons(
  candidate: RoutingCandidate,
  harness: HarnessAvailability | undefined,
  model: ModelAvailability | undefined,
  task: TaskDescriptor,
  policy: RoutingPolicy,
): string[] {
  return [
    ...(policy.allowedProviders.includes(candidate.model.provider)
      ? []
      : ['provider-denied']),
    ...accessReasons(harness, task, policy),
    ...separationReasons(harness, task, policy),
    ...costReasons(model, policy),
    ...concurrencyReasons(harness, policy),
  ]
}

function capabilityReasons(
  candidate: RoutingCandidate,
  harness: HarnessAvailability | undefined,
  task: TaskDescriptor,
): string[] {
  const reasons: string[] = []
  const harnessCapabilities: readonly string[] = harness?.capabilities ?? []
  const required = new Set<string>([
    task.access,
    ...(task.network === 'required' ? ['network'] : []),
    ...task.capabilities,
    ...candidate.model.requiredCapabilities,
  ])
  for (const capability of required) {
    if (!ROUTING_CAPABILITIES.has(capability)) {
      reasons.push(`unknown-capability-${capability}`)
    } else if (!harnessCapabilities.includes(capability)) {
      reasons.push(`capability-${capability}`)
    }
  }
  return reasons
}

function capacityReasons(
  harness: HarnessAvailability | undefined,
  model: ModelAvailability | undefined,
  task: TaskDescriptor,
): string[] {
  const reasons: string[] = []
  const minimumContext = ROUTING_CONTEXT_MINIMUM_TOKENS[task.context]
  if (
    task.context !== 'small' &&
    (model?.contextWindow === undefined ||
      !Number.isSafeInteger(model.contextWindow) ||
      model.contextWindow < 1)
  ) {
    reasons.push('context-unknown')
  } else if (
    model?.contextWindow !== undefined &&
    model.contextWindow < minimumContext
  ) {
    reasons.push('context-too-small')
  }
  if (task.duration !== 'short' && harness?.maxDuration === undefined) {
    reasons.push('duration-unknown')
  } else if (
    harness?.maxDuration !== undefined &&
    DURATION_RANK[harness.maxDuration] < DURATION_RANK[task.duration]
  ) {
    reasons.push('duration-too-short')
  }
  return reasons
}

export function eligibleRoutingCandidates(
  candidates: readonly RoutingCandidate[],
  availability: RoutingAvailability,
  task: TaskDescriptor,
  policy: RoutingPolicy,
): { eligible: RoutingCandidate[]; dropped: EligibilityDrop[] } {
  const eligible: RoutingCandidate[] = []
  const dropped: EligibilityDrop[] = []
  for (const candidate of candidates) {
    const harness = availability.harnesses.get(candidate.harness.id)
    const model = availability.models.get(candidate.model.id)
    const reasons = [
      ...availabilityReasons(harness, model, policy),
      ...policyReasons(candidate, harness, model, task, policy),
      ...capabilityReasons(candidate, harness, task),
      ...capacityReasons(harness, model, task),
    ]
    if (reasons.length === 0) {
      eligible.push(candidate)
    } else {
      dropped.push({
        candidateId: candidate.id,
        reasons: [...new Set(reasons)],
      })
    }
  }
  return { eligible, dropped }
}
