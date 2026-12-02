import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  orchestrateEvent,
  recoverQueuedEvents,
} from '../../../../../../.vowen/scripts/ai/balancer/events/orchestration.mts'
import { EventStateStore } from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type {
  EventJudgmentEvaluator,
  EventOwner,
  EventPolicy,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../../.vowen/scripts/state/db.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

function createStore(t: test.TestContext, maxEntries = 1000): EventStateStore {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  return new EventStateStore({ database: () => db, maxEntries })
}

const ACTIVE_POLICY: EventPolicy = {
  confidenceThreshold: 0.7,
  marginThreshold: 0.2,
  maxQueueAgeMs: 30_000,
  maxSummaryCharacters: 256,
  mode: 'active',
}

const OWNER: EventOwner = {
  active: true,
  id: 'owner-1',
  repository: 'vowen',
  taskId: 'task-1',
  typedInbox: true,
}

function makeEvent(
  overrides: Partial<OrchestrationEvent> = {},
): OrchestrationEvent {
  return {
    id: 'evt-orch-1',
    ownerActive: true,
    ownerId: 'owner-1',
    repository: 'vowen',
    source: 'system',
    summary: 'Task progress update',
    taskId: 'task-1',
    type: 'tool',
    urgency: 'low',
    ...overrides,
  }
}

function makeChoiceEvaluator(
  choice: string,
  probabilities: Record<string, number>,
): EventJudgmentEvaluator {
  return (async () => ({
    answers: {
      event_action: {
        choice,
        confidence: probabilities[choice] ?? 0,
        probabilities,
        type: 'choice',
      },
    },
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: 'test-model',
      providerRequestId: 'req-orch',
      usage: { inputTokens: 1, outputTokens: 1 },
      usageStatus: 'provider-reported',
    },
  })) as unknown as EventJudgmentEvaluator
}

test('orchestrateEvent handles queue disposition across missing wake, enqueue success, capacity/bound failure, and store throw', async t => {
  const queueEvaluator = makeChoiceEvaluator('queue', {
    append_task: 0.05,
    human_attention: 0.05,
    queue: 0.85,
    route_subagent: 0.02,
    wake_orchestrator: 0.03,
  })

  const store = createStore(t)
  const noWake = await orchestrateEvent({
    deliver: async () => true,
    evaluator: queueEvaluator,
    event: makeEvent({ id: 'evt-q-nowake' }),
    now: 10_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    store,
  })
  assert.equal(noWake.acknowledged, false)
  assert.equal(noWake.queued, false)
  assert.equal(noWake.disposition.action, 'wake-orchestrator')
  assert.equal(noWake.disposition.reason, 'queue-consumer-unavailable')

  const enqueued = await orchestrateEvent({
    deliver: async () => true,
    evaluator: queueEvaluator,
    event: makeEvent({ id: 'evt-q-ok' }),
    now: 10_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    queueWake: async () => true,
    store,
  })
  assert.equal(enqueued.acknowledged, false)
  assert.equal(enqueued.queued, true)
  assert.equal(enqueued.disposition.action, 'queue')

  const tinyStore = createStore(t, 1)
  assert.equal(
    tinyStore.enqueue(makeEvent({ id: 'evt-filler' }), 20_000, 30_000, 10_000),
    true,
  )
  const full = await orchestrateEvent({
    deliver: async () => true,
    evaluator: queueEvaluator,
    event: makeEvent({ id: 'evt-q-full' }),
    now: 10_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    queueWake: async () => true,
    store: tinyStore,
  })
  assert.equal(full.acknowledged, false)
  assert.equal(full.queued, false)
  assert.equal(full.disposition.action, 'wake-orchestrator')
  assert.equal(full.disposition.reason, 'queue-capacity-or-bound')

  const throwingStore = {
    enqueue: () => {
      throw new Error('disk io error')
    },
    hasAcknowledgedDigest: () => false,
  } as unknown as EventStateStore
  const storeFailure = await orchestrateEvent({
    deliver: async () => true,
    evaluator: queueEvaluator,
    event: makeEvent({ id: 'evt-q-err' }),
    now: 10_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    queueWake: async () => true,
    store: throwingStore,
  })
  assert.equal(storeFailure.acknowledged, false)
  assert.equal(storeFailure.queued, false)
  assert.equal(storeFailure.disposition.action, 'wake-orchestrator')
  assert.equal(storeFailure.disposition.reason, 'queue-store-failure')
})

test('orchestrateEvent handles append-task, route-subagent, and non-delivery pass-through dispositions', async t => {
  const store = createStore(t)

  const appendEvaluator = makeChoiceEvaluator('append_task', {
    append_task: 0.85,
    human_attention: 0.03,
    queue: 0.05,
    route_subagent: 0.04,
    wake_orchestrator: 0.03,
  })

  const appended = await orchestrateEvent({
    deliver: async () => true,
    evaluator: appendEvaluator,
    event: makeEvent({ id: 'evt-append-ok' }),
    now: 20_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    store,
  })
  assert.equal(appended.acknowledged, true)
  assert.equal(appended.queued, false)
  assert.equal(appended.disposition.action, 'append-task')

  const routeUnack = await orchestrateEvent({
    deliver: async () => false,
    event: makeEvent({
      explicitRecipient: 'owner-1',
      id: 'evt-route-fail',
    }),
    now: 20_000,
    owners: [OWNER],
    policy: ACTIVE_POLICY,
    store,
  })
  assert.equal(routeUnack.acknowledged, false)
  assert.equal(routeUnack.queued, false)
  assert.equal(routeUnack.disposition.action, 'wake-orchestrator')
  assert.equal(routeUnack.disposition.reason, 'delivery-unacknowledged')

  const offMode = await orchestrateEvent({
    deliver: async () => true,
    event: makeEvent({ id: 'evt-off' }),
    owners: [OWNER],
    policy: { ...ACTIVE_POLICY, mode: 'off' },
    store,
  })
  assert.equal(offMode.acknowledged, false)
  assert.equal(offMode.queued, false)
  assert.equal(offMode.disposition.action, 'wake-orchestrator')
  assert.equal(offMode.disposition.reason, 'routing-off')
})

test('recoverQueuedEvents acknowledges woken events, releases failed/throwing wakes, and handles store errors', async t => {
  const store = createStore(t)
  assert.equal(
    store.enqueue(makeEvent({ id: 'evt-rec-ack' }), 1000, 10_000, 500),
    true,
  )
  assert.equal(
    store.enqueue(makeEvent({ id: 'evt-rec-false' }), 1000, 10_000, 500),
    true,
  )
  assert.equal(
    store.enqueue(makeEvent({ id: 'evt-rec-throw' }), 1000, 10_000, 500),
    true,
  )

  const recovery = await recoverQueuedEvents({
    now: 2000,
    store,
    wake: async ref => {
      if (ref.eventId === 'evt-rec-ack') {
        return true
      }
      if (ref.eventId === 'evt-rec-throw') {
        throw new Error('wake failed')
      }
      return false
    },
  })
  assert.deepEqual(recovery.acknowledged, ['evt-rec-ack'])
  assert.deepEqual(recovery.released, ['evt-rec-false', 'evt-rec-throw'])

  const brokenStore = {
    acknowledgeQueued: () => {
      throw new Error('ack boom')
    },
    claimDue: () => [
      {
        eventId: 'evt-rec-broken',
        repository: 'vowen',
        source: 'system' as const,
        type: 'tool' as const,
        wakeAtMs: 1000,
      },
    ],
    releaseQueued: () => {},
  } as unknown as EventStateStore

  const brokenRecovery = await recoverQueuedEvents({
    now: 2000,
    store: brokenStore,
    wake: async () => true,
  })
  assert.deepEqual(brokenRecovery.acknowledged, [])
  assert.deepEqual(brokenRecovery.released, ['evt-rec-broken'])
})

test('orchestrateEvent and recoverQueuedEvents default to isolated state store when store option is omitted', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-orch-state-'))
  setPath('socket-state-dir', tmpDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tmpDir, { force: true, recursive: true })
  })

  const offOutcome = await orchestrateEvent({
    deliver: async () => false,
    event: makeEvent({ id: 'evt-default-store' }),
    owners: [OWNER],
    policy: { ...ACTIVE_POLICY, mode: 'off' },
  })
  assert.equal(offOutcome.acknowledged, false)
  assert.equal(offOutcome.queued, false)

  const recovered = await recoverQueuedEvents({
    wake: async () => true,
  })
  assert.deepEqual(recovered, { acknowledged: [], released: [] })
})
