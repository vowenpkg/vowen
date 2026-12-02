import { decideRouting, manualRoutingDecision } from './decision.mts'
import { deterministicRoutingOrder } from './fallback.mts'
import { requestRoutingJudgment } from './request.mts'
import type {
  EligibilityDrop,
  RoutingCandidate,
  RoutingDecision,
  RoutingJudgmentEvaluator,
  RoutingPolicy,
  TaskDescriptor,
} from './types.mts'

export async function pickRoutingModel(input: {
  readonly evaluator?: RoutingJudgmentEvaluator | undefined
  readonly candidates: readonly RoutingCandidate[]
  readonly dropped: readonly EligibilityDrop[]
  readonly policy: RoutingPolicy
  readonly task: TaskDescriptor
  readonly signal?: AbortSignal | undefined
}): Promise<RoutingDecision> {
  const eligible = deterministicRoutingOrder(input.candidates)
  if (eligible.length === 0) {
    return manualRoutingDecision(
      [],
      input.dropped,
      input.policy,
      'No candidate passed deterministic eligibility.',
    )
  }
  if (input.policy.mode === 'off') {
    return manualRoutingDecision(
      eligible,
      input.dropped,
      input.policy,
      'Jev routing is disabled or unavailable. Use the deterministic roster.',
    )
  }
  if (eligible.length === 1) {
    const decision = manualRoutingDecision(
      eligible,
      input.dropped,
      input.policy,
      'One candidate passed deterministic eligibility.',
    )
    return input.policy.mode === 'shadow'
      ? { ...decision, advised: eligible[0]!.id }
      : { ...decision, mode: 'picked', selected: eligible[0]!.id }
  }
  if (input.evaluator === undefined) {
    return manualRoutingDecision(
      eligible,
      input.dropped,
      input.policy,
      'Jev routing is unavailable. Use the deterministic roster.',
    )
  }
  try {
    const judgment = await requestRoutingJudgment(
      input.evaluator,
      input.task,
      eligible,
      { signal: input.signal },
    )
    if (input.signal?.aborted === true) {
      return manualRoutingDecision(
        eligible,
        input.dropped,
        input.policy,
        'Jev routing was cancelled. Use the deterministic roster.',
      )
    }
    const advice = decideRouting(
      judgment,
      eligible,
      input.dropped,
      input.policy,
    )
    if (input.policy.mode !== 'shadow') {
      return advice
    }
    return {
      ...advice,
      advised: advice.selected,
      mode: 'manual',
      selected: undefined,
      explanation:
        advice.selected === undefined
          ? `Shadow routing kept the baseline selection. ${advice.explanation}`
          : `Shadow routing advised ${advice.selected}; the baseline selection remains current.`,
    }
  } catch {
    return manualRoutingDecision(
      eligible,
      input.dropped,
      input.policy,
      'Jev routing failed. Use the deterministic roster.',
    )
  }
}
