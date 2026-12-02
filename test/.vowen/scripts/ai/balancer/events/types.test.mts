import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  EventAction,
  EventChoice,
  EventDecision,
  EventExecutionResult,
  EventJudgment,
  EventJudgmentEvaluator,
  EventMode,
  EventOwner,
  EventPolicy,
  EventRoutingResult,
  EventType,
  OrchestrationEvent,
  QueuedEventReference,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'

test('events/types module loads cleanly and defines expected event contracts', async () => {
  const mod =
    await import('../../../../../../.vowen/scripts/ai/balancer/events/types.mts')
  assert.equal(typeof mod, 'object')

  const action: EventAction = 'route-subagent'
  const eventType: EventType = 'tool'
  const mode: EventMode = 'active'
  const event: OrchestrationEvent = {
    id: 'evt-1',
    type: eventType,
    source: 'system',
    urgency: 'normal',
    repository: 'vowen',
    ownerActive: true,
    summary: 'Build completed',
  }
  const policy: EventPolicy = {
    mode,
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
    maxQueueAgeMs: 60_000,
    maxSummaryCharacters: 256,
  }
  const choice: EventChoice = { id: action, probability: 0.9 }
  const judgment: EventJudgment = { choices: [choice], requestId: 'req-1' }
  const decision: EventDecision = {
    action,
    reason: 'jev-choice',
    distribution: judgment.choices,
    confidence: 0.9,
    margin: 0.8,
    requestId: 'req-1',
  }
  const routingResult: EventRoutingResult = {
    disposition: decision,
    mode: policy.mode,
  }
  const executionResult: EventExecutionResult = {
    ...routingResult,
    acknowledged: true,
    queued: false,
  }
  const owner: EventOwner = {
    id: 'owner-1',
    active: true,
    repository: 'vowen',
    taskId: 'task-1',
    typedInbox: true,
  }
  const queuedRef: QueuedEventReference = {
    eventId: event.id,
    ownerId: owner.id,
    repository: event.repository,
    source: event.source,
    taskId: owner.taskId,
    type: event.type,
    wakeAtMs: 1000,
  }
  const evaluator: EventJudgmentEvaluator | undefined = undefined

  assert.equal(executionResult.acknowledged, true)
  assert.equal(queuedRef.eventId, 'evt-1')
  assert.equal(evaluator, undefined)
})
