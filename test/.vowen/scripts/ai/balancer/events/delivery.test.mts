import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { deliverEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/delivery.mts'
import { EventStateStore } from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type {
  EventDecision,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

function createStore(t: test.TestContext): EventStateStore {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  return new EventStateStore({ database: () => db })
}

const SAMPLE_EVENT: OrchestrationEvent = {
  duplicateDigest: 'dig-deliv-1',
  id: 'evt-deliv-1',
  ownerActive: true,
  repository: 'vowen',
  source: 'system',
  summary: 'Build completed',
  type: 'tool',
  urgency: 'low',
}

const APPEND_DECISION: EventDecision = {
  action: 'append-task',
  confidence: 0.9,
  distribution: [{ id: 'append-task', probability: 0.9 }],
  margin: 0.8,
  reason: 'jev-choice',
  requestId: 'req-1',
}

test('deliverEvent returns non-delivery decisions immediately without invoking store or deliver', async t => {
  const store = createStore(t)
  let called = false
  const queueDecision: EventDecision = {
    ...APPEND_DECISION,
    action: 'queue',
  }
  const result = await deliverEvent(SAMPLE_EVENT, queueDecision, {
    deliver: async () => {
      called = true
      return true
    },
    store,
  })
  assert.equal(result, queueDecision)
  assert.equal(called, false)
})

test('deliverEvent reserves, acknowledges, and preserves decision on successful delivery', async t => {
  const store = createStore(t)
  const routeDecision: EventDecision = {
    ...APPEND_DECISION,
    action: 'route-subagent',
  }
  const result = await deliverEvent(SAMPLE_EVENT, routeDecision, {
    deliver: async () => true,
    now: 5000,
    store,
  })
  assert.equal(result, routeDecision)
  assert.equal(store.hasAcknowledgedDigest('dig-deliv-1', 5001), true)
  assert.equal(store.receiptCount(), 1)
})

test('deliverEvent wakes orchestrator when claim is already reserved', async t => {
  const store = createStore(t)
  assert.equal(store.reserveDelivery(SAMPLE_EVENT.id, 1000), true)

  const result = await deliverEvent(SAMPLE_EVENT, APPEND_DECISION, {
    deliver: async () => true,
    now: 1100,
    store,
  })
  assert.equal(result.action, 'wake-orchestrator')
  assert.equal(result.reason, 'delivery-already-claimed')
  assert.equal(result.requestId, 'req-1')
})

test('deliverEvent releases claim and wakes orchestrator when deliver returns false or throws', async t => {
  const store = createStore(t)

  const unack = await deliverEvent(SAMPLE_EVENT, APPEND_DECISION, {
    deliver: async () => false,
    store,
  })
  assert.equal(unack.action, 'wake-orchestrator')
  assert.equal(unack.reason, 'delivery-unacknowledged')
  // Claim was released so event can be reserved again.
  assert.equal(store.reserveDelivery(SAMPLE_EVENT.id), true)
  store.releaseDelivery(SAMPLE_EVENT.id)

  const threw = await deliverEvent(SAMPLE_EVENT, APPEND_DECISION, {
    deliver: async () => {
      throw new Error('transport down')
    },
    now: 2000,
    store,
  })
  assert.equal(threw.action, 'wake-orchestrator')
  assert.equal(threw.reason, 'delivery-unacknowledged')
  assert.equal(store.reserveDelivery(SAMPLE_EVENT.id, 2000), true)
})

test('deliverEvent swallows releaseDelivery error inside catch block', async () => {
  const throwingStore = {
    reserveDelivery: () => true,
    acknowledgeDelivery: () => {},
    releaseDelivery: () => {
      throw new Error('sqlite busy')
    },
  } as unknown as EventStateStore

  const result = await deliverEvent(SAMPLE_EVENT, APPEND_DECISION, {
    deliver: async () => {
      throw new Error('deliver failed')
    },
    now: 3000,
    store: throwingStore,
  })
  assert.equal(result.action, 'wake-orchestrator')
  assert.equal(result.reason, 'delivery-unacknowledged')
})
