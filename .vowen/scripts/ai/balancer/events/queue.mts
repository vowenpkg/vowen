import type { EventStateStore } from './store.mts'
import type { OrchestrationEvent, QueuedEventReference } from './types.mts'

export class BoundedEventQueue {
  readonly #store: EventStateStore

  constructor(store: EventStateStore) {
    this.#store = store
  }

  enqueue(
    event: OrchestrationEvent,
    wakeAtMs: number,
    maxQueueAgeMs: number,
    now = Date.now(),
  ): boolean {
    return this.#store.enqueue(event, wakeAtMs, maxQueueAgeMs, now)
  }

  claimDue(now = Date.now()): readonly QueuedEventReference[] {
    return this.#store.claimDue(now)
  }

  acknowledge(eventId: string, now = Date.now()): boolean {
    return this.#store.acknowledgeQueued(eventId, now)
  }

  release(eventId: string): void {
    this.#store.releaseQueued(eventId)
  }
}
