import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { EVENT_QUESTION_KEY } from '../../../../../../.vowen/scripts/ai/balancer/events/request.mts'
import { routeEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/service.mts'
import { EventStateStore } from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type {
  EventJudgmentEvaluator,
  EventOwner,
  EventPolicy,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import { JudgmentError } from '../../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import type {
  JudgmentAnswers,
  JudgmentQuestions,
  JudgmentReceipt,
} from '../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

const RECEIPT: JudgmentReceipt = {
  costStatus: 'unavailable',
  model: 'test-model',
  providerRequestId: 'req-svc-1',
  usage: { inputTokens: 12, outputTokens: 4 },
  usageStatus: 'provider-reported',
}

function makePolicy(overrides: Partial<EventPolicy> = {}): EventPolicy {
  return {
    mode: 'active',
    confidenceThreshold: 0.6,
    marginThreshold: 0.2,
    maxQueueAgeMs: 30_000,
    maxSummaryCharacters: 200,
    ...overrides,
  }
}

function makeEvent(
  overrides: Partial<OrchestrationEvent> = {},
): OrchestrationEvent {
  return {
    id: 'evt-svc-1',
    type: 'tool',
    source: 'system',
    urgency: 'normal',
    repository: 'vowen',
    ownerActive: true,
    summary: 'Task update',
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

function createMemoryStore(t: test.TestContext): EventStateStore {
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  return new EventStateStore({ database: () => db })
}

test('routeEvent handles deterministic decisions across active, shadow, and off modes', async () => {
  const urgent = makeEvent({ urgency: 'high' })
  const activeUrgent = await routeEvent({
    event: urgent,
    owners: [],
    policy: makePolicy({ mode: 'active' }),
  })
  assert.equal(activeUrgent.mode, 'active')
  assert.equal(activeUrgent.disposition.action, 'wake-orchestrator')
  assert.equal(activeUrgent.advice, undefined)

  const shadowUrgent = await routeEvent({
    event: urgent,
    owners: [],
    policy: makePolicy({ mode: 'shadow' }),
  })
  assert.equal(shadowUrgent.mode, 'shadow')
  assert.equal(shadowUrgent.disposition.action, 'wake-orchestrator')
  assert.equal(shadowUrgent.advice, undefined)

  const security = makeEvent({ securityAlert: true })
  const shadowSecurity = await routeEvent({
    event: security,
    owners: [],
    policy: makePolicy({ mode: 'shadow' }),
  })
  assert.equal(shadowSecurity.mode, 'shadow')
  assert.equal(shadowSecurity.disposition.action, 'wake-orchestrator')
  assert.equal(shadowSecurity.disposition.reason, 'shadow-preserves-wake')
  assert.equal(shadowSecurity.advice?.action, 'human-attention')

  const offSecurity = await routeEvent({
    event: security,
    owners: [],
    policy: makePolicy({ mode: 'off' }),
  })
  assert.equal(offSecurity.mode, 'off')
  assert.equal(offSecurity.disposition.action, 'wake-orchestrator')
  assert.equal(offSecurity.disposition.reason, 'routing-off')
  assert.equal(offSecurity.advice?.action, 'human-attention')
})

test('routeEvent returns routing-off fallback when policy mode is off for non-deterministic events', async () => {
  const res = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy({ mode: 'off' }),
  })
  assert.deepEqual(res, {
    disposition: {
      action: 'wake-orchestrator',
      reason: 'routing-off',
      distribution: [],
      confidence: 0,
      margin: 0,
    },
    mode: 'off',
  })
})

test('routeEvent deduplicates verified acknowledged digests and handles dedup store errors', async t => {
  const store = createMemoryStore(t)
  const now = 1_000_000
  const event = makeEvent({
    duplicateDigest: 'digest-abc',
    duplicateVerified: true,
  })

  // Not yet acknowledged -> falls through to judgment-unavailable (no evaluator)
  const notDup = await routeEvent({
    event,
    owners: [],
    policy: makePolicy({ mode: 'active' }),
    store,
    now,
  })
  assert.equal(notDup.disposition.reason, 'judgment-unavailable')

  assert.equal(store.reserveDelivery(event.id, now), true)
  store.acknowledgeDelivery(event, 'wake-orchestrator', now)

  const dupActive = await routeEvent({
    event,
    owners: [],
    policy: makePolicy({ mode: 'active' }),
    store,
    now: now + 10,
  })
  assert.equal(dupActive.disposition.action, 'discard-duplicate')
  assert.equal(dupActive.disposition.reason, 'verified-acknowledged-duplicate')

  const dupShadow = await routeEvent({
    event,
    owners: [],
    policy: makePolicy({ mode: 'shadow' }),
    store,
    now: now + 10,
  })
  assert.equal(dupShadow.disposition.action, 'wake-orchestrator')
  assert.equal(dupShadow.disposition.reason, 'shadow-preserves-wake')
  assert.equal(dupShadow.advice?.action, 'discard-duplicate')

  const brokenStore = new EventStateStore({
    database: () => {
      throw new Error('db broken')
    },
  })
  const storeErr = await routeEvent({
    event,
    owners: [],
    policy: makePolicy({ mode: 'active' }),
    store: brokenStore,
    now,
  })
  assert.equal(storeErr.disposition.action, 'wake-orchestrator')
  assert.equal(storeErr.disposition.reason, 'dedup-store-failure')
})

test('routeEvent handles explicitRecipient with matching and missing owners', async t => {
  const store = createMemoryStore(t)
  const owner = makeOwner({ id: 'agent-a' })

  const routed = await routeEvent({
    event: makeEvent({ explicitRecipient: 'agent-a' }),
    owners: [owner],
    policy: makePolicy({ mode: 'active' }),
    store,
  })
  assert.equal(routed.disposition.action, 'route-subagent')
  assert.equal(routed.disposition.reason, 'explicit-recipient')

  const missing = await routeEvent({
    event: makeEvent({ explicitRecipient: 'agent-missing' }),
    owners: [owner],
    policy: makePolicy({ mode: 'active' }),
    store,
  })
  assert.equal(missing.disposition.action, 'wake-orchestrator')
  assert.equal(missing.disposition.reason, 'explicit-recipient-unavailable')
})

test('routeEvent rejects unsafe event metadata and omits direct actions when no owner matches', async () => {
  let called = false
  const evaluator: EventJudgmentEvaluator = async () => {
    called = true
    return { ok: false, code: 'disabled', status: 'disabled' }
  }

  // Omitting store here also exercises `input.store ?? new EventStateStore()` without DB access.
  const unsafe = await routeEvent({
    event: makeEvent({ summary: 'Read /Users/alice/secret.txt' }),
    owners: [],
    policy: makePolicy(),
    evaluator,
  })
  assert.equal(called, false)
  assert.equal(unsafe.disposition.action, 'wake-orchestrator')
  assert.equal(unsafe.disposition.reason, 'unsafe-event-metadata')
})

test('routeEvent evaluates judgment with and without matching owner, and handles shadow mode', async t => {
  const store = createMemoryStore(t)
  let seenCriteriaKeys: string[] = []
  const evaluator: EventJudgmentEvaluator = async req => {
    const q = (
      req.questions as unknown as Record<
        string,
        { criteria: Record<string, string> }
      >
    )[EVENT_QUESTION_KEY]!
    seenCriteriaKeys = Object.keys(q.criteria)
    const probs: Record<string, number> = seenCriteriaKeys.includes(
      'route_subagent',
    )
      ? {
          route_subagent: 0.85,
          append_task: 0.05,
          queue: 0.05,
          wake_orchestrator: 0.03,
          human_attention: 0.02,
        }
      : {
          queue: 0.85,
          wake_orchestrator: 0.1,
          human_attention: 0.05,
        }
    return {
      ok: true,
      receipt: RECEIPT,
      answers: {
        [EVENT_QUESTION_KEY]: {
          choice: Object.keys(probs)[0]!,
          confidence: 0.85,
          probabilities: probs,
          type: 'choice',
        },
      } as unknown as JudgmentAnswers<JudgmentQuestions>,
    }
  }

  const noOwnerRes = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy({ mode: 'active' }),
    evaluator,
    store,
    now: 5000,
  })
  assert.deepEqual(seenCriteriaKeys, [
    'queue',
    'wake_orchestrator',
    'human_attention',
  ])
  assert.equal(noOwnerRes.disposition.action, 'queue')
  assert.equal(noOwnerRes.disposition.queueUntilMs, 35_000)

  const withOwnerRes = await routeEvent({
    event: makeEvent({ ownerId: 'owner-1' }),
    owners: [makeOwner({ id: 'owner-1' })],
    policy: makePolicy({ mode: 'shadow' }),
    evaluator,
    store,
    now: 5000,
  })
  assert.deepEqual(seenCriteriaKeys, [
    'route_subagent',
    'append_task',
    'queue',
    'wake_orchestrator',
    'human_attention',
  ])
  assert.equal(withOwnerRes.disposition.action, 'wake-orchestrator')
  assert.equal(withOwnerRes.disposition.reason, 'shadow-preserves-wake')
  assert.equal(withOwnerRes.advice?.action, 'route-subagent')
})

test('routeEvent handles unavailable judgments, aborted signals, JudgmentError, and provider failures', async t => {
  const store = createMemoryStore(t)

  const budgetOut = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy(),
    store,
    evaluator: async () => ({
      ok: false,
      code: 'budget_exhausted',
      status: 'cooldown',
    }),
  })
  assert.equal(budgetOut.disposition.reason, 'budget-exhausted')

  const unavailableOut = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy(),
    store,
    evaluator: async () => ({
      ok: false,
      code: 'provider_unavailable',
      status: 'unavailable',
    }),
  })
  assert.equal(
    unavailableOut.disposition.reason,
    'judgment-provider-unavailable',
  )

  const controller = new AbortController()
  const abortedOut = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy(),
    store,
    signal: controller.signal,
    evaluator: async () => {
      controller.abort()
      return {
        ok: false,
        code: 'provider_unavailable',
        status: 'unavailable',
      }
    },
  })
  assert.equal(abortedOut.disposition.reason, 'judgment-aborted')

  const judgmentErrOut = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy(),
    store,
    evaluator: async () => {
      throw new JudgmentError('timed_out')
    },
  })
  assert.equal(judgmentErrOut.disposition.reason, 'judgment-timed-out')

  const genericErrOut = await routeEvent({
    event: makeEvent(),
    owners: [],
    policy: makePolicy(),
    store,
    evaluator: async () => {
      throw new Error('unexpected crash')
    },
  })
  assert.equal(genericErrOut.disposition.reason, 'provider-failure')
})
