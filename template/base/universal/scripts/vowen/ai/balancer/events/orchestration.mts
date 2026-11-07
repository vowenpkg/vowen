import { deliverEvent } from './delivery.mts'
import { routeEvent } from './service.mts'
import { EventStateStore } from './store.mts'
import type {
  EventDecision,
  EventExecutionResult,
  EventJudgmentEvaluator,
  EventOwner,
  EventPolicy,
  OrchestrationEvent,
  QueuedEventReference,
} from './types.mts'
import type { EventDeliverer } from './delivery.mts'

function wakeDecision(decision: EventDecision, reason: string): EventDecision {
  return {
    action: 'wake-orchestrator',
    reason,
    distribution: decision.distribution,
    confidence: decision.confidence,
    margin: decision.margin,
    requestId: decision.requestId,
  }
}

export async function orchestrateEvent(input: {
  readonly deliver: EventDeliverer
  readonly evaluator?: EventJudgmentEvaluator | undefined
  readonly event: OrchestrationEvent
  readonly now?: number | undefined
  readonly owners: readonly EventOwner[]
  readonly policy: EventPolicy
  readonly queueWake?:
    | ((event: QueuedEventReference) => Promise<boolean>)
    | undefined
  readonly signal?: AbortSignal | undefined
  readonly store?: EventStateStore | undefined
}): Promise<EventExecutionResult> {
  const store = input.store ?? new EventStateStore()
  const routed = await routeEvent({
    evaluator: input.evaluator,
    event: input.event,
    now: input.now,
    owners: input.owners,
    policy: input.policy,
    signal: input.signal,
    store,
  })
  const { disposition } = routed
  if (disposition.action === 'queue') {
    if (input.queueWake === undefined) {
      return {
        ...routed,
        acknowledged: false,
        disposition: wakeDecision(disposition, 'queue-consumer-unavailable'),
        queued: false,
      }
    }
    try {
      const queued = store.enqueue(
        input.event,
        disposition.queueUntilMs ?? Number.NaN,
        input.policy.maxQueueAgeMs,
        input.now,
      )
      return queued
        ? { ...routed, acknowledged: false, queued: true }
        : {
            ...routed,
            acknowledged: false,
            disposition: wakeDecision(disposition, 'queue-capacity-or-bound'),
            queued: false,
          }
    } catch {
      return {
        ...routed,
        acknowledged: false,
        disposition: wakeDecision(disposition, 'queue-store-failure'),
        queued: false,
      }
    }
  }
  if (
    disposition.action === 'append-task' ||
    disposition.action === 'route-subagent'
  ) {
    const delivered = await deliverEvent(input.event, disposition, {
      deliver: input.deliver,
      now: input.now,
      store,
    })
    return {
      ...routed,
      acknowledged: delivered.action === disposition.action,
      disposition: delivered,
      queued: false,
    }
  }
  return { ...routed, acknowledged: false, queued: false }
}

export interface QueueRecoveryResult {
  readonly acknowledged: readonly string[]
  readonly released: readonly string[]
}

export async function recoverQueuedEvents(input: {
  readonly now?: number | undefined
  readonly store?: EventStateStore | undefined
  readonly wake: (event: QueuedEventReference) => Promise<boolean>
}): Promise<QueueRecoveryResult> {
  const store = input.store ?? new EventStateStore()
  const queued = store.claimDue(input.now)
  const acknowledged: string[] = []
  const released: string[] = []
  for (const event of queued) {
    let woke = false
    try {
      woke = await input.wake(event)
    } catch {}
    try {
      if (woke && store.acknowledgeQueued(event.eventId, input.now)) {
        acknowledged.push(event.eventId)
      } else {
        store.releaseQueued(event.eventId)
        released.push(event.eventId)
      }
    } catch {
      released.push(event.eventId)
    }
  }
  return { acknowledged, released }
}
