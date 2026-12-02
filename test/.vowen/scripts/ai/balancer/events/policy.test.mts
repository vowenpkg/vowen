import assert from 'node:assert/strict'
import test from 'node:test'

import {
  deterministicEventDecision,
  EVENT_JUDGMENT_ACTIONS,
} from '../../../../../../.vowen/scripts/ai/balancer/events/policy.mts'
import type {
  EventPolicy,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'

const BASE_POLICY: EventPolicy = {
  confidenceThreshold: 0.7,
  marginThreshold: 0.2,
  maxQueueAgeMs: 30_000,
  maxSummaryCharacters: 50,
  mode: 'active',
}

function makeEvent(
  overrides: Partial<OrchestrationEvent> = {},
): OrchestrationEvent {
  return {
    id: 'evt-policy-1',
    ownerActive: true,
    repository: 'vowen',
    source: 'system',
    summary: 'Regular update',
    type: 'tool',
    urgency: 'normal',
    ...overrides,
  }
}

test('EVENT_JUDGMENT_ACTIONS lists expected judgment actions', () => {
  assert.deepEqual(EVENT_JUDGMENT_ACTIONS, [
    'route-subagent',
    'append-task',
    'queue',
    'wake-orchestrator',
    'human-attention',
  ])
})

test('deterministicEventDecision enforces summary bounds and user intents', () => {
  const overBound = deterministicEventDecision(
    makeEvent({ summary: 'a'.repeat(51) }),
    BASE_POLICY,
  )
  assert.equal(overBound?.action, 'wake-orchestrator')
  assert.equal(overBound?.reason, 'summary-exceeds-bound')

  for (const intent of [
    'approval',
    'cancel',
    'credential',
    'objective',
    'status',
  ] as const) {
    const decision = deterministicEventDecision(
      makeEvent({ intent, type: 'user' }),
      BASE_POLICY,
    )
    assert.equal(decision?.action, 'wake-orchestrator')
    assert.equal(decision?.reason, `user-${intent}`)
  }

  assert.equal(
    deterministicEventDecision(makeEvent({ type: 'user' }), BASE_POLICY),
    undefined,
  )
  assert.equal(
    deterministicEventDecision(
      makeEvent({ intent: 'ordinary', type: 'user' }),
      BASE_POLICY,
    ),
    undefined,
  )
  assert.equal(
    deterministicEventDecision(
      makeEvent({ intent: 'approval', type: 'email' }),
      BASE_POLICY,
    ),
    undefined,
  )
})

test('deterministicEventDecision enforces security alerts, required results, and urgency/deadlines', () => {
  const security = deterministicEventDecision(
    makeEvent({ securityAlert: true }),
    BASE_POLICY,
  )
  assert.equal(security?.action, 'human-attention')
  assert.equal(security?.reason, 'security-alert')

  const published = deterministicEventDecision(
    makeEvent({ publishResult: true }),
    BASE_POLICY,
  )
  assert.equal(published?.action, 'wake-orchestrator')
  assert.equal(published?.reason, 'required-result')

  const failedGate = deterministicEventDecision(
    makeEvent({ outcome: 'failure', requiredGate: true }),
    BASE_POLICY,
  )
  assert.equal(failedGate?.action, 'wake-orchestrator')
  assert.equal(failedGate?.reason, 'required-result')

  assert.equal(
    deterministicEventDecision(
      makeEvent({ outcome: 'success', requiredGate: true }),
      BASE_POLICY,
    ),
    undefined,
  )

  const highUrgency = deterministicEventDecision(
    makeEvent({ urgency: 'high' }),
    BASE_POLICY,
  )
  assert.equal(highUrgency?.action, 'wake-orchestrator')
  assert.equal(highUrgency?.reason, 'urgent-event')

  const dueDeadline = deterministicEventDecision(
    makeEvent({ deadlineMs: 1000 }),
    BASE_POLICY,
    { now: 1000 },
  )
  assert.equal(dueDeadline?.action, 'wake-orchestrator')
  assert.equal(dueDeadline?.reason, 'urgent-event')

  assert.equal(
    deterministicEventDecision(makeEvent({ deadlineMs: 2000 }), BASE_POLICY, {
      now: 1000,
    }),
    undefined,
  )
})
