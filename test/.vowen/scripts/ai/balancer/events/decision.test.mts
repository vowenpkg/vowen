import assert from 'node:assert/strict'
import test from 'node:test'

import { decideEvent } from '../../../../../../.vowen/scripts/ai/balancer/events/decision.mts'
import type {
  EventAction,
  EventJudgment,
  EventPolicy,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'

const BASE_POLICY: EventPolicy = {
  confidenceThreshold: 0.7,
  marginThreshold: 0.2,
  maxQueueAgeMs: 30_000,
  maxSummaryCharacters: 256,
  mode: 'active',
}

const ALLOWED: readonly EventAction[] = [
  'append-task',
  'queue',
  'wake-orchestrator',
]

test('decideEvent normalizes valid distributions, breaks ties alphabetically, and computes queueUntilMs', () => {
  const judgment: EventJudgment = {
    choices: [
      { id: 'wake-orchestrator', probability: 0.1 },
      { id: 'queue', probability: 0.8 },
      { id: 'append-task', probability: 0.1 },
    ],
    requestId: 'req-queue',
  }

  const queued = decideEvent(judgment, BASE_POLICY, ALLOWED, { now: 1000 })
  assert.equal(queued.action, 'queue')
  assert.equal(queued.reason, 'jev-choice')
  assert.equal(queued.confidence, 0.8)
  assert.ok(Math.abs(queued.margin - 0.7) < 1e-9)
  assert.equal(queued.queueUntilMs, 31_000)
  assert.equal(queued.requestId, 'req-queue')
  assert.deepEqual(
    queued.distribution.map(c => c.id),
    ['queue', 'append-task', 'wake-orchestrator'],
  )

  const nonQueue = decideEvent(
    {
      choices: [
        { id: 'append-task', probability: 0.78 },
        { id: 'queue', probability: 0.12 },
        { id: 'wake-orchestrator', probability: 0.1 },
      ],
      requestId: 'req-append',
    },
    BASE_POLICY,
    ALLOWED,
  )
  assert.equal(nonQueue.action, 'append-task')
  assert.equal(nonQueue.reason, 'jev-choice')
  assert.equal(nonQueue.queueUntilMs, undefined)

  const singleAllowed = decideEvent(
    { choices: [{ id: 'wake-orchestrator', probability: 1 }] },
    BASE_POLICY,
    ['wake-orchestrator'],
  )
  assert.equal(singleAllowed.action, 'wake-orchestrator')
  assert.equal(singleAllowed.confidence, 1)
  assert.equal(singleAllowed.margin, 1)
})

test('decideEvent falls back to wake-orchestrator when thresholds are unmet', () => {
  const lowConfidence = decideEvent(
    {
      choices: [
        { id: 'append-task', probability: 0.6 },
        { id: 'queue', probability: 0.2 },
        { id: 'wake-orchestrator', probability: 0.2 },
      ],
      requestId: 'req-low-conf',
    },
    BASE_POLICY,
    ALLOWED,
  )
  assert.equal(lowConfidence.action, 'wake-orchestrator')
  assert.equal(lowConfidence.reason, 'indeterminate-judgment')
  assert.equal(lowConfidence.queueUntilMs, undefined)

  const lowMargin = decideEvent(
    {
      choices: [
        { id: 'append-task', probability: 0.55 },
        { id: 'queue', probability: 0.45 },
      ],
      requestId: 'req-low-margin',
    },
    { ...BASE_POLICY, confidenceThreshold: 0.5, marginThreshold: 0.2 },
    ['append-task', 'queue'],
  )
  assert.equal(lowMargin.action, 'wake-orchestrator')
  assert.equal(lowMargin.reason, 'indeterminate-judgment')
})

test('decideEvent rejects invalid, duplicate, out-of-range, incomplete, or unnormalized distributions', () => {
  const invalidCases: readonly EventJudgment[] = [
    {
      choices: [
        { id: 'append-task', probability: 0.8 },
        { id: 'human-attention', probability: 0.1 },
        { id: 'wake-orchestrator', probability: 0.1 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: 0.5 },
        { id: 'append-task', probability: 0.5 },
        { id: 'wake-orchestrator', probability: 0 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: Number.NaN },
        { id: 'queue', probability: 0.5 },
        { id: 'wake-orchestrator', probability: 0.5 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: -0.1 },
        { id: 'queue', probability: 0.6 },
        { id: 'wake-orchestrator', probability: 0.5 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: 1.2 },
        { id: 'queue', probability: 0 },
        { id: 'wake-orchestrator', probability: 0 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: 0.9 },
        { id: 'queue', probability: 0.1 },
      ],
    },
    {
      choices: [
        { id: 'append-task', probability: 0.5 },
        { id: 'queue', probability: 0.2 },
        { id: 'wake-orchestrator', probability: 0.1 },
      ],
    },
  ]

  for (const judgment of invalidCases) {
    const decision = decideEvent(judgment, BASE_POLICY, ALLOWED)
    assert.equal(decision.action, 'wake-orchestrator')
    assert.equal(decision.reason, 'indeterminate-judgment')
    assert.deepEqual(decision.distribution, [])
    assert.equal(decision.confidence, 0)
    assert.equal(decision.margin, 0)
  }
})
