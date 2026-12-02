import type { EventStateStore } from './store.mts'
import type { EventDecision, OrchestrationEvent } from './types.mts'

export type EventDeliverer = (
  event: OrchestrationEvent,
  decision: EventDecision,
) => Promise<boolean>

export async function deliverEvent(
  event: OrchestrationEvent,
  decision: EventDecision,
  config: {
    readonly deliver: EventDeliverer
    readonly now?: number | undefined
    readonly store: EventStateStore
  },
): Promise<EventDecision> {
  if (
    decision.action !== 'append-task' &&
    decision.action !== 'route-subagent'
  ) {
    return decision
  }
  const now = config.now ?? Date.now()
  try {
    if (!config.store.reserveDelivery(event.id, now)) {
      return wakeAfterDelivery(decision, 'delivery-already-claimed')
    }
    if (await config.deliver(event, decision)) {
      config.store.acknowledgeDelivery(event, decision.action, now)
      return decision
    }
    config.store.releaseDelivery(event.id)
  } catch {
    try {
      config.store.releaseDelivery(event.id)
    } catch {}
  }
  return wakeAfterDelivery(decision, 'delivery-unacknowledged')
}

function wakeAfterDelivery(
  decision: EventDecision,
  reason: string,
): EventDecision {
  return {
    action: 'wake-orchestrator',
    reason,
    distribution: decision.distribution,
    confidence: decision.confidence,
    margin: decision.margin,
    requestId: decision.requestId,
  }
}
