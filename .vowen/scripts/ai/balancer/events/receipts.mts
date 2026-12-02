import type { EventAction, OrchestrationEvent } from './types.mts'

export interface EventReceipt {
  readonly eventId: string
  readonly action: EventAction
  readonly createdAtMs: number
  readonly acknowledged: boolean
}

export function eventReceipt(
  event: OrchestrationEvent,
  action: EventAction,
  config: {
    readonly acknowledged: boolean
    readonly now?: number | undefined
  },
): EventReceipt {
  const options = { __proto__: null, ...config }
  return {
    eventId: event.id,
    action,
    createdAtMs: options.now ?? Date.now(),
    acknowledged: options.acknowledged,
  }
}
