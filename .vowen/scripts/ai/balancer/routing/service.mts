import { detectRoutingAvailability } from './availability.mts'
import {
  ROUTING_HARNESSES,
  ROUTING_MODELS,
  routingCandidates,
} from './catalog.mts'
import { eligibleRoutingCandidates } from './eligibility.mts'
import { pickRoutingModel } from './model-picker.mts'
import type {
  AvailabilityProbe,
  ModelAvailabilityProbe,
} from './availability.mts'
import type {
  RoutingAvailability,
  RoutingDecision,
  RoutingJudgmentEvaluator,
  RoutingPolicy,
  TaskDescriptor,
} from './types.mts'

export async function routeTask(input: {
  readonly evaluator?: RoutingJudgmentEvaluator | undefined
  readonly policy: RoutingPolicy
  readonly probe: AvailabilityProbe
  readonly modelProbe: ModelAvailabilityProbe
  readonly task: TaskDescriptor
  readonly signal?: AbortSignal | undefined
}): Promise<RoutingDecision> {
  const availability = await detectRoutingAvailability(
    ROUTING_HARNESSES,
    ROUTING_MODELS,
    input.probe,
    input.modelProbe,
  )
  return await routeAvailableTask({
    availability,
    evaluator: input.evaluator,
    policy: input.policy,
    signal: input.signal,
    task: input.task,
  })
}

export async function routeAvailableTask(input: {
  readonly availability: RoutingAvailability
  readonly evaluator?: RoutingJudgmentEvaluator | undefined
  readonly policy: RoutingPolicy
  readonly signal?: AbortSignal | undefined
  readonly task: TaskDescriptor
}): Promise<RoutingDecision> {
  const { eligible, dropped } = eligibleRoutingCandidates(
    routingCandidates(),
    input.availability,
    input.task,
    input.policy,
  )
  return await pickRoutingModel({
    evaluator: input.evaluator,
    candidates: eligible,
    dropped,
    policy: input.policy,
    signal: input.signal,
    task: input.task,
  })
}
