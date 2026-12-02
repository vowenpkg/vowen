import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { EventDeduplicator } from '../../../../../../.vowen/scripts/ai/balancer/events/deduplication.mts'
import { EventStateStore } from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type { OrchestrationEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

function createStore(t: test.TestContext): EventStateStore {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  return new EventStateStore({ database: () => db })
}

const SAMPLE_EVENT: OrchestrationEvent = {
  duplicateDigest: 'digest-123',
  id: 'evt-dedup-1',
  ownerActive: true,
  repository: 'vowen',
  source: 'system',
  summary: 'Task update',
  type: 'tool',
  urgency: 'normal',
}

test('EventDeduplicator delegates digest lookup and respects expiry and undefined digests', t => {
  const store = createStore(t)
  const deduplicator = new EventDeduplicator(store)

  assert.equal(deduplicator.has(undefined), false)
  assert.equal(deduplicator.has('digest-123'), false)

  const now = 10_000
  assert.equal(store.reserveDelivery(SAMPLE_EVENT.id, now), true)
  store.acknowledgeDelivery(SAMPLE_EVENT, 'append-task', now)

  assert.equal(deduplicator.has('digest-123', now + 1000), true)
  assert.equal(
    deduplicator.has('digest-123', now + 24 * 60 * 60 * 1000 + 1),
    false,
  )
})
