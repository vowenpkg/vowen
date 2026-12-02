import assert from 'node:assert/strict'
import test from 'node:test'

import { matchingEventOwner } from '../../../../../../.vowen/scripts/ai/balancer/events/task-matching.mts'
import type {
  EventOwner,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'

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
    summary: 'Tool finished',
    ...overrides,
  }
}

function makeOwner(overrides: Partial<EventOwner> = {}): EventOwner {
  return {
    id: 'owner-1',
    active: true,
    repository: 'vowen',
    taskId: 'task-1',
    typedInbox: true,
    ...overrides,
  }
}

test('matchingEventOwner filters inactive, non-typed-inbox, and other-repo owners', () => {
  const event = makeEvent({ ownerId: 'owner-1', taskId: 'task-1' })
  const owners: EventOwner[] = [
    makeOwner({ id: 'owner-1', active: false }),
    makeOwner({ id: 'owner-1', typedInbox: false }),
    makeOwner({ id: 'owner-1', repository: 'other-repo' }),
  ]

  assert.equal(matchingEventOwner(event, owners), undefined)
  assert.equal(matchingEventOwner(event, []), undefined)
})

test('matchingEventOwner prioritizes explicitRecipient when defined', () => {
  const target = makeOwner({ id: 'explicit-owner', taskId: 'task-9' })
  const decoy = makeOwner({ id: 'owner-1', taskId: 'task-1' })
  const event = makeEvent({
    explicitRecipient: 'explicit-owner',
    ownerId: 'owner-1',
    taskId: 'task-1',
  })

  assert.equal(matchingEventOwner(event, [decoy, target]), target)
  assert.equal(matchingEventOwner(event, [decoy]), undefined)
})

test('matchingEventOwner matches by ownerId or taskId when explicitRecipient is undefined', () => {
  const byOwner = makeOwner({ id: 'owner-match', taskId: 'other-task' })
  const byTask = makeOwner({ id: 'other-owner', taskId: 'task-match' })

  assert.equal(
    matchingEventOwner(makeEvent({ ownerId: 'owner-match', taskId: 'none' }), [
      byTask,
      byOwner,
    ]),
    byOwner,
  )
  assert.equal(
    matchingEventOwner(makeEvent({ ownerId: 'none', taskId: 'task-match' }), [
      byOwner,
      byTask,
    ]),
    byTask,
  )
  assert.equal(
    matchingEventOwner(makeEvent({ ownerId: 'none', taskId: 'none' }), [
      byOwner,
      byTask,
    ]),
    undefined,
  )
})
