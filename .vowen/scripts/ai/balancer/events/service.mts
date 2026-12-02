import { JudgmentError } from '../../typed-judgment/errors.mts'
import { EventDeduplicator } from './deduplication.mts'
import { decideEvent } from './decision.mts'
import { eventJudgmentState } from './egress.mts'
import {
  deterministicEventDecision,
  EVENT_JUDGMENT_ACTIONS,
} from './policy.mts'
import { requestEventJudgment } from './request.mts'
import { EventStateStore } from './store.mts'
import { matchingEventOwner } from './task-matching.mts'
import type {
  EventAction,
  EventDecision,
  EventJudgmentEvaluator,
  EventOwner,
  EventPolicy,
  EventRoutingResult,
  OrchestrationEvent,
} from './types.mts'

function eventFallback(reason: string): EventDecision {
  return {
    action: 'wake-orchestrator',
    reason,
    distribution: [],
    confidence: 0,
    margin: 0,
  }
}

function routeResult(
  policy: EventPolicy,
  advice: EventDecision,
): EventRoutingResult {
  return policy.mode === 'active'
    ? { disposition: advice, mode: policy.mode }
    : {
        advice,
        disposition: eventFallback(
          policy.mode === 'shadow' ? 'shadow-preserves-wake' : 'routing-off',
        ),
        mode: policy.mode,
      }
}

function unavailableReason(code: string): string {
  return code === 'budget_exhausted'
    ? 'budget-exhausted'
    : `judgment-${code.replaceAll('_', '-')}`
}

function assertEventSignalActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new JudgmentError('aborted')
  }
}

function deterministicEventResult(
  policy: EventPolicy,
  decision: EventDecision,
): EventRoutingResult {
  return policy.mode === 'active' || decision.action === 'wake-orchestrator'
    ? { disposition: decision, mode: policy.mode }
    : routeResult(policy, decision)
}

interface RouteEventInput {
  readonly evaluator?: EventJudgmentEvaluator | undefined
  readonly event: OrchestrationEvent
  readonly owners: readonly EventOwner[]
  readonly policy: EventPolicy
  readonly signal?: AbortSignal | undefined
  readonly store?: EventStateStore | undefined
  readonly now?: number | undefined
}

function duplicateEventResult(
  input: RouteEventInput,
  store: EventStateStore,
): EventRoutingResult | undefined {
  if (!input.event.duplicateVerified) {
    return undefined
  }
  try {
    if (
      !new EventDeduplicator(store).has(input.event.duplicateDigest, input.now)
    ) {
      return undefined
    }
    return routeResult(input.policy, {
      action: 'discard-duplicate',
      reason: 'verified-acknowledged-duplicate',
      distribution: [],
      confidence: 1,
      margin: 1,
    })
  } catch {
    return {
      disposition: eventFallback('dedup-store-failure'),
      mode: input.policy.mode,
    }
  }
}

export async function routeEvent(
  input: RouteEventInput,
): Promise<EventRoutingResult> {
  const deterministic = deterministicEventDecision(input.event, input.policy, {
    now: input.now,
  })
  if (deterministic) {
    return deterministicEventResult(input.policy, deterministic)
  }
  if (input.policy.mode === 'off') {
    return {
      disposition: eventFallback('routing-off'),
      mode: input.policy.mode,
    }
  }
  const store = input.store ?? new EventStateStore()
  const duplicate = duplicateEventResult(input, store)
  if (duplicate !== undefined) {
    return duplicate
  }
  const owner = matchingEventOwner(input.event, input.owners)
  if (input.event.explicitRecipient !== undefined) {
    const advice =
      owner === undefined
        ? eventFallback('explicit-recipient-unavailable')
        : {
            action: 'route-subagent' as const,
            reason: 'explicit-recipient',
            distribution: [],
            confidence: 1,
            margin: 1,
          }
    return routeResult(input.policy, advice)
  }
  if (input.evaluator === undefined) {
    return {
      disposition: eventFallback('judgment-unavailable'),
      mode: input.policy.mode,
    }
  }
  const state = eventJudgmentState(
    input.event,
    owner === undefined ? 'no-matching-owner' : 'matching-owner',
  )
  if (state === undefined) {
    return {
      disposition: eventFallback('unsafe-event-metadata'),
      mode: input.policy.mode,
    }
  }
  const directActions = new Set<EventAction>(['append-task', 'route-subagent'])
  const allowed =
    owner === undefined
      ? EVENT_JUDGMENT_ACTIONS.filter(action => !directActions.has(action))
      : EVENT_JUDGMENT_ACTIONS
  try {
    const result = await requestEventJudgment(input.evaluator, allowed, state, {
      signal: input.signal,
    })
    assertEventSignalActive(input.signal)
    const advice = result.ok
      ? decideEvent(result.judgment, input.policy, allowed, { now: input.now })
      : eventFallback(unavailableReason(result.unavailable.code))
    return routeResult(input.policy, advice)
  } catch (error) {
    const reason =
      error instanceof JudgmentError
        ? unavailableReason(error.code)
        : 'provider-failure'
    return {
      disposition: eventFallback(reason),
      mode: input.policy.mode,
    }
  }
}
