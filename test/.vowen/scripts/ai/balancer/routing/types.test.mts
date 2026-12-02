import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ROUTING_CATALOG_VERSION,
  ROUTING_POLICY_VERSION,
  ROUTING_PROFILE_VERSION,
  ROUTING_REQUEST_DEADLINE_MS,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'
import type {
  EligibilityDrop,
  HarnessAvailability,
  HarnessRecord,
  ModelAvailability,
  ModelPolicy,
  RoutingAvailability,
  RoutingCandidate,
  RoutingDecision,
  RoutingJudgment,
  RoutingJudgmentEvaluator,
  RoutingPolicy,
  TaskDescriptor,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

test('routing type constants and structural contracts hold', async () => {
  assert.equal(ROUTING_CATALOG_VERSION, '1')
  assert.equal(ROUTING_POLICY_VERSION, '1')
  assert.equal(ROUTING_PROFILE_VERSION, '1')
  assert.equal(ROUTING_REQUEST_DEADLINE_MS, 1500)

  const harness: HarnessRecord = {
    id: 'opencode',
    probe: 'opencode',
    hybrid: true,
  }
  const model: ModelPolicy = {
    id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    provider: 'fireworks-ai',
    catalogPriority: 0,
    suitable: 'routine edits',
    unsuitable: 'browser tasks',
    allowedHarnesses: ['opencode'],
    requiredCapabilities: ['read'],
  }
  const candidate: RoutingCandidate = {
    id: `${harness.id}:${model.id}`,
    harness,
    model,
  }
  const task: TaskDescriptor = {
    category: 'code',
    access: 'read',
    capabilities: ['read'],
    network: 'forbidden',
    breadth: 'one-file',
    duration: 'short',
    context: 'small',
    taskClass: 'mechanical',
    reversibility: 'reversible',
    blastRadius: 'local',
    repositoryRules: false,
    independentAuthorship: false,
  }
  const policy: RoutingPolicy = {
    mode: 'on',
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
    allowedProviders: ['fireworks-ai'],
    allowNetwork: false,
    allowWrite: true,
    requireIsolation: false,
    requireIndependentReview: false,
    requireSoaked: false,
    requireConcurrencyCapacity: false,
    maxInputCostPerMtok: 2,
  }
  const harnessAvail: HarnessAvailability = {
    installed: true,
    authenticated: true,
    capabilities: ['read'],
    networkAccess: 'none',
  }
  const modelAvail: ModelAvailability = {
    available: true,
    soaked: true,
    contextWindow: 128_000,
    inputCostPerMtok: 0.5,
  }
  const availability: RoutingAvailability = {
    harnesses: new Map([[harness.id, harnessAvail]]),
    models: new Map([[model.id, modelAvail]]),
  }
  const drop: EligibilityDrop = {
    candidateId: 'codex:gpt-6-luna',
    reasons: ['harness-unavailable'],
  }
  const judgment: RoutingJudgment = {
    choices: [{ id: candidate.id, probability: 1 }],
    confidence: 0.9,
    requestId: 'req-1',
    model: { provider: 'typesafe', id: 'judge-1' },
    durationMs: 12,
    inputTokens: 100,
    outputTokens: 20,
    estimatedCostUsd: 0.001,
    costStatus: 'estimated',
  }
  const evaluator: RoutingJudgmentEvaluator = async () => ({
    ok: false,
    code: 'disabled',
    status: 'disabled',
  })
  const decision: RoutingDecision = {
    mode: 'picked',
    baselineSelection: 'current',
    selected: candidate.id,
    rolloutMode: 'on',
    eligible: [candidate.id],
    fallbackDestinations: ['current', 'subagent'],
    distribution: judgment.choices,
    confidence: judgment.confidence,
    margin: 1,
    confidenceThreshold: policy.confidenceThreshold,
    marginThreshold: policy.marginThreshold,
    dropped: [drop],
    versions: {
      catalog: ROUTING_CATALOG_VERSION,
      policy: ROUTING_POLICY_VERSION,
      profile: ROUTING_PROFILE_VERSION,
    },
    requestId: judgment.requestId,
    model: judgment.model,
    durationMs: judgment.durationMs,
    usage: {
      inputTokens: judgment.inputTokens,
      outputTokens: judgment.outputTokens,
    },
    estimatedCostUsd: judgment.estimatedCostUsd,
    costStatus: judgment.costStatus,
    explanation: 'Picked candidate.',
  }

  assert.equal(availability.harnesses.get('opencode')?.installed, true)
  assert.equal(availability.models.get(model.id)?.available, true)
  assert.equal(decision.selected, candidate.id)
  assert.equal(task.access, 'read')
  assert.equal((await evaluator({} as never)).ok, false)
})
