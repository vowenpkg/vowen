import type { EventStateStore } from './store.mts'

export class EventDeduplicator {
  readonly #store: EventStateStore

  constructor(store: EventStateStore) {
    this.#store = store
  }

  has(digest: string | undefined, now = Date.now()): boolean {
    return this.#store.hasAcknowledgedDigest(digest, now)
  }
}
