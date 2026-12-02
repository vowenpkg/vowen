import assert from 'node:assert/strict'
import test from 'node:test'

import { eventReceipt } from '../../../../../../.vowen/scripts/ai/balancer/events/receipts.mts'
import type { OrchestrationEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'

const SAMPLE_EVENT: OrchestrationEvent = {
  id: 'evt-receipt-1',
  ownerActive: true,
  repository: 'vowen',
  source: 'system',
  summary: 'Receipt test',
  type: 'tool',
  urgency: 'normal',
}

test('eventReceipt builds a receipt with explicit or default timestamp', () => {
  const explicit = eventReceipt(SAMPLE_EVENT, 'append-task', {
    acknowledged: true,
    now: 42_000,
  })
  assert.deepEqual(explicit, {
    acknowledged: true,
    action: 'append-task',
    createdAtMs: 42_000,
    eventId: 'evt-receipt-1',
  })

  const before = Date.now()
  const defaulted = eventReceipt(SAMPLE_EVENT, 'queue', {
    acknowledged: false,
  })
  const after = Date.now()
  assert.equal(defaulted.eventId, 'evt-receipt-1')
  assert.equal(defaulted.action, 'queue')
  assert.equal(defaulted.acknowledged, false)
  assert.ok(defaulted.createdAtMs >= before && defaulted.createdAtMs <= after)
})
