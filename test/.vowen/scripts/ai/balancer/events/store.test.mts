import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import {
  EVENT_DEDUP_TTL_MS,
  EVENT_DELIVERY_CLAIM_TTL_MS,
  EVENT_STORE_MAX_ENTRIES,
  EventStateStore,
} from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type { OrchestrationEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../../.vowen/scripts/state/db.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

function makeEvent(
  overrides: Partial<OrchestrationEvent> = {},
): OrchestrationEvent {
  return {
    id: 'evt-1',
    type: 'tool',
    source: 'system',
    urgency: 'normal',
    repository: 'vowen',
    ownerActive: true,
    summary: 'Tool output',
    ...overrides,
  }
}

function createMemoryStore(
  t: test.TestContext,
  options: {
    dedupTtlMs?: number
    deliveryClaimTtlMs?: number
    maxEntries?: number
  } = {},
): { db: DatabaseSync; store: EventStateStore } {
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  const store = new EventStateStore({
    database: () => db,
    ...options,
  })
  return { db, store }
}

test('EventStateStore validates configuration limits and exposes defaults', t => {
  assert.equal(EVENT_DEDUP_TTL_MS, 24 * 60 * 60 * 1000)
  assert.equal(EVENT_DELIVERY_CLAIM_TTL_MS, 60 * 1000)
  assert.equal(EVENT_STORE_MAX_ENTRIES, 1000)

  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => new EventStateStore({ dedupTtlMs: bad }),
      /Event store configuration rejected\. Where: dedupTtlMs/,
    )
    assert.throws(
      () => new EventStateStore({ deliveryClaimTtlMs: bad }),
      /Event store configuration rejected\. Where: deliveryClaimTtlMs/,
    )
    assert.throws(
      () => new EventStateStore({ maxEntries: bad }),
      /Event store configuration rejected\. Where: maxEntries/,
    )
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-event-store-'))
  closeVowenState()
  setPath('socket-state-dir', tmpDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const defaultStore = new EventStateStore()
  assert.equal(defaultStore.receiptCount(), 0)
  assert.equal(defaultStore.hasAcknowledgedDigest(undefined), false)
  assert.equal(defaultStore.hasAcknowledgedDigest('missing-digest'), false)
})

test('EventStateStore handles delivery reservation, expiry, capacity, release, and acknowledgement', t => {
  const { db, store } = createMemoryStore(t, {
    dedupTtlMs: 500,
    deliveryClaimTtlMs: 100,
    maxEntries: 2,
  })

  // Reserve, duplicate-reserve rejection, and release
  assert.equal(store.reserveDelivery('e1', 1000), true)
  assert.equal(store.reserveDelivery('e1', 1050), false)
  store.releaseDelivery('e1')
  assert.equal(store.reserveDelivery('e1', 1050), true)

  // Expired claim is purged on next reserveDelivery
  assert.equal(store.reserveDelivery('e1', 1150), true)

  // Capacity bound on jev_event_delivery
  assert.equal(store.reserveDelivery('e2', 1150), true)
  assert.equal(store.reserveDelivery('e3', 1150), false)

  // Acknowledge without duplicateDigest
  store.acknowledgeDelivery(makeEvent({ id: 'e1' }), 'wake-orchestrator', 1160)
  assert.equal(store.receiptCount(), 1)
  // Releasing an acknowledged delivery does not remove it
  store.releaseDelivery('e1')
  assert.equal(store.reserveDelivery('e1', 1161), false)

  // Acknowledging an unreserved or already-acknowledged event throws and rolls back
  assert.throws(
    () =>
      store.acknowledgeDelivery(
        makeEvent({ id: 'e1' }),
        'wake-orchestrator',
        1162,
      ),
    /Event acknowledgement rejected/,
  )
  assert.throws(
    () =>
      store.acknowledgeDelivery(
        makeEvent({ id: 'never-reserved' }),
        'wake-orchestrator',
        1162,
      ),
    /Event acknowledgement rejected/,
  )

  // Acknowledge with duplicateDigest, ON CONFLICT update, and pruning to maxEntries=2
  store.acknowledgeDelivery(
    makeEvent({ id: 'e2', duplicateDigest: 'dig-1' }),
    'route-subagent',
    1170,
  )
  assert.equal(store.hasAcknowledgedDigest('dig-1', 1200), true)

  assert.equal(store.reserveDelivery('e3', 1700), true)
  store.acknowledgeDelivery(
    makeEvent({ id: 'e3', duplicateDigest: 'dig-1' }),
    'append-task',
    1710,
  )
  assert.equal(store.hasAcknowledgedDigest('dig-1', 1800), true)

  // Fill beyond maxEntries=2 in dedup & receipt tables to exercise pruning
  assert.equal(store.reserveDelivery('e4', 2500), true)
  store.acknowledgeDelivery(
    makeEvent({ id: 'e4', duplicateDigest: 'dig-2' }),
    'queue',
    2510,
  )
  assert.equal(store.reserveDelivery('e5', 2600), true)
  store.acknowledgeDelivery(
    makeEvent({ id: 'e5', duplicateDigest: 'dig-3' }),
    'human-attention',
    2610,
  )

  assert.equal(store.receiptCount(), 2)
  const dedupCount = db
    .prepare('SELECT COUNT(*) AS count FROM jev_event_dedup')
    .get() as { count: number }
  assert.equal(dedupCount.count, 2)
  assert.equal(store.hasAcknowledgedDigest('dig-1', 2620), false)
  // Expiry purge
  assert.equal(store.hasAcknowledgedDigest('dig-3', 3200), false)
})

test('EventStateStore handles enqueue, claimDue, releaseQueued, and acknowledgeQueued', t => {
  const { store } = createMemoryStore(t, {
    deliveryClaimTtlMs: 100,
    maxEntries: 2,
  })
  const now = 10_000

  // Invalid wake times
  assert.equal(
    store.enqueue(makeEvent({ id: 'bad-float' }), 10_000.5, 5000, now),
    false,
  )
  assert.equal(
    store.enqueue(makeEvent({ id: 'bad-past' }), 9999, 5000, now),
    false,
  )
  assert.equal(
    store.enqueue(makeEvent({ id: 'bad-far' }), 15_001, 5000, now),
    false,
  )

  // Enqueue two events (one with taskId/ownerId, one without)
  const e1 = makeEvent({ id: 'q1', taskId: 't1', ownerId: 'o1' })
  const e2 = makeEvent({ id: 'q2' })
  assert.equal(store.enqueue(e1, 10_050, 5000, now), true)
  // Idempotent enqueue of existing eventId
  assert.equal(store.enqueue(e1, 10_050, 5000, now), true)
  assert.equal(store.enqueue(e2, 10_100, 5000, now), true)
  // Queue capacity reached (maxEntries = 2)
  assert.equal(store.enqueue(makeEvent({ id: 'q3' }), 10_150, 5000, now), false)

  // Nothing due yet at now
  assert.deepEqual(store.claimDue(now), [])

  // At 10_060, q1 is due; q2 is still in the future
  const claimed1 = store.claimDue(10_060)
  assert.deepEqual(claimed1, [
    {
      eventId: 'q1',
      ownerId: 'o1',
      repository: 'vowen',
      source: 'system',
      taskId: 't1',
      type: 'tool',
      wakeAtMs: 10_050,
    },
  ])
  // q1 is currently claimed
  assert.deepEqual(store.claimDue(10_070), [])

  // releaseQueued clears claim_until so q1 can be claimed again
  store.releaseQueued('q1')
  const reclaimed = store.claimDue(10_120)
  assert.deepEqual(
    reclaimed.map(item => item.eventId),
    ['q1', 'q2'],
  )
  assert.equal(reclaimed[1]?.ownerId, undefined)
  assert.equal(reclaimed[1]?.taskId, undefined)

  // Claim expires after deliveryClaimTtlMs (100ms)
  const expiredReclaimed = store.claimDue(10_220)
  assert.equal(expiredReclaimed.length, 2)

  // acknowledgeQueued removes from queue and records receipt
  assert.equal(store.acknowledgeQueued('missing-id', 10_230), false)
  assert.equal(store.acknowledgeQueued('q1', 10_230), true)
  assert.equal(store.acknowledgeQueued('q2', 10_231), true)
  assert.deepEqual(store.claimDue(10_300), [])
})

test('EventStateStore methods work with default now=Date.now() and rollback on DB error', t => {
  const { store } = createMemoryStore(t)
  const now = Date.now()
  const event = makeEvent({ id: 'def-1', duplicateDigest: 'dig-def' })

  assert.equal(store.reserveDelivery(event.id), true)
  store.acknowledgeDelivery(event, 'wake-orchestrator')
  assert.equal(store.hasAcknowledgedDigest('dig-def'), true)
  assert.equal(
    store.enqueue(makeEvent({ id: 'def-q' }), now + 60_000, 120_000),
    true,
  )
  assert.deepEqual(store.claimDue(), [])
  assert.equal(store.acknowledgeQueued('def-q'), true)

  const uninitializedDb = new DatabaseSync(':memory:')
  t.after(() => uninitializedDb.close())
  const brokenStore = new EventStateStore({ database: () => uninitializedDb })
  assert.throws(() => brokenStore.hasAcknowledgedDigest('x', 1000))
})
