import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  EligibilityDrop,
  RoutingCandidate,
  RoutingJudgmentEvaluator,
  RoutingPolicy,
  TaskDescriptor,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

const OFFLOAD_PROVIDERS_URL = new URL(
  '../../../../../../.vowen/scripts/offload/providers.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const { pickRoutingModel } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/model-picker.mts')
const { ROUTING_QUESTION_KEY } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/request.mts')

test.after(() => {
  hooks.deregister()
})

function makeCandidate(id: string, catalogPriority: number): RoutingCandidate {
  return {
    id,
    harness: { id: 'opencode', probe: 'opencode', hybrid: true },
    model: {
      id: id.split(':')[1] ?? id,
      provider: 'fireworks-ai',
      catalogPriority,
      suitable: 'general',
      unsuitable: 'none',
      allowedHarnesses: ['opencode'],
      requiredCapabilities: ['read'],
    },
  }
}

function makePolicy(overrides: Partial<RoutingPolicy> = {}): RoutingPolicy {
  return {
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
    ...overrides,
  }
}

function makeTask(): TaskDescriptor {
  return {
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
}

const DROPPED: readonly EligibilityDrop[] = [
  { candidateId: 'codex:other', reasons: ['harness-unavailable'] },
]

test('pickRoutingModel returns no-eligible-candidate when candidates list is empty', async () => {
  const decision = await pickRoutingModel({
    candidates: [],
    dropped: DROPPED,
    policy: makePolicy(),
    task: makeTask(),
  })
  assert.equal(decision.mode, 'no-eligible-candidate')
  assert.deepEqual(decision.eligible, [])
  assert.deepEqual(decision.dropped, DROPPED)
  assert.equal(
    decision.explanation,
    'No candidate passed deterministic eligibility.',
  )
})

test('pickRoutingModel returns manual decision when mode is off', async () => {
  const c1 = makeCandidate('opencode:b', 2)
  const c0 = makeCandidate('opencode:a', 1)
  const decision = await pickRoutingModel({
    candidates: [c1, c0],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'off' }),
    task: makeTask(),
  })
  assert.equal(decision.mode, 'manual')
  assert.deepEqual(decision.eligible, ['opencode:a', 'opencode:b'])
  assert.equal(
    decision.explanation,
    'Jev routing is disabled or unavailable. Use the deterministic roster.',
  )
})

test('pickRoutingModel short-circuits single eligible candidate in on and shadow modes', async () => {
  const only = makeCandidate('opencode:solo', 0)

  const pickedDecision = await pickRoutingModel({
    candidates: [only],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'on' }),
    task: makeTask(),
  })
  assert.equal(pickedDecision.mode, 'picked')
  assert.equal(pickedDecision.selected, 'opencode:solo')
  assert.equal(pickedDecision.advised, undefined)

  const shadowDecision = await pickRoutingModel({
    candidates: [only],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'shadow' }),
    task: makeTask(),
  })
  assert.equal(shadowDecision.mode, 'manual')
  assert.equal(shadowDecision.selected, undefined)
  assert.equal(shadowDecision.advised, 'opencode:solo')
})

test('pickRoutingModel returns manual decision when evaluator is undefined', async () => {
  const decision = await pickRoutingModel({
    candidates: [
      makeCandidate('opencode:a', 0),
      makeCandidate('opencode:b', 1),
    ],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'on' }),
    task: makeTask(),
  })
  assert.equal(decision.mode, 'manual')
  assert.equal(
    decision.explanation,
    'Jev routing is unavailable. Use the deterministic roster.',
  )
})

test('pickRoutingModel picks candidate in on mode and handles indeterminate in shadow mode', async () => {
  const c0 = makeCandidate('opencode:a', 0)
  const c1 = makeCandidate('opencode:b', 1)

  const confidentEvaluator: RoutingJudgmentEvaluator = async () => ({
    ok: true,
    answers: {
      [ROUTING_QUESTION_KEY]: {
        type: 'choice',
        choice: 'candidate_1',
        confidence: 0.9,
        probabilities: { candidate_0: 0.1, candidate_1: 0.9 },
      },
    },
    receipt: {
      costStatus: 'unavailable',
      model: 'judge',
      providerRequestId: 'req-1',
      usage: { inputTokens: 50, outputTokens: 10 },
      usageStatus: 'provider-reported',
    },
  })

  const onDecision = await pickRoutingModel({
    evaluator: confidentEvaluator,
    candidates: [c0, c1],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'on' }),
    task: makeTask(),
  })
  assert.equal(onDecision.mode, 'picked')
  assert.equal(onDecision.selected, 'opencode:b')

  const shadowAdvised = await pickRoutingModel({
    evaluator: confidentEvaluator,
    candidates: [c0, c1],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'shadow' }),
    task: makeTask(),
  })
  assert.equal(shadowAdvised.mode, 'manual')
  assert.equal(shadowAdvised.selected, undefined)
  assert.equal(shadowAdvised.advised, 'opencode:b')
  assert.equal(
    shadowAdvised.explanation,
    'Shadow routing advised opencode:b; the baseline selection remains current.',
  )

  const lowConfidenceEvaluator: RoutingJudgmentEvaluator = async () => ({
    ok: true,
    answers: {
      [ROUTING_QUESTION_KEY]: {
        type: 'choice',
        choice: 'candidate_0',
        confidence: 0.4,
        probabilities: { candidate_0: 0.52, candidate_1: 0.48 },
      },
    },
    receipt: {
      costStatus: 'unavailable',
      model: 'judge',
      usage: { inputTokens: 50, outputTokens: 10 },
      usageStatus: 'provider-reported',
    },
  })

  const shadowIndeterminate = await pickRoutingModel({
    evaluator: lowConfidenceEvaluator,
    candidates: [c0, c1],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'shadow' }),
    task: makeTask(),
  })
  assert.equal(shadowIndeterminate.mode, 'manual')
  assert.equal(shadowIndeterminate.selected, undefined)
  assert.equal(shadowIndeterminate.advised, undefined)
  assert.match(
    shadowIndeterminate.explanation,
    /^Shadow routing kept the baseline selection\./,
  )
})

test('pickRoutingModel handles aborted signal and evaluator failures gracefully', async () => {
  const c0 = makeCandidate('opencode:a', 0)
  const c1 = makeCandidate('opencode:b', 1)
  const controller = new AbortController()

  const abortingEvaluator: RoutingJudgmentEvaluator = async () => {
    controller.abort()
    return {
      ok: true,
      answers: {
        [ROUTING_QUESTION_KEY]: {
          type: 'choice',
          choice: 'candidate_0',
          confidence: 0.95,
          probabilities: { candidate_0: 0.95, candidate_1: 0.05 },
        },
      },
      receipt: {
        costStatus: 'unavailable',
        model: 'judge',
        usage: { inputTokens: 10, outputTokens: 5 },
        usageStatus: 'provider-reported',
      },
    }
  }

  const cancelled = await pickRoutingModel({
    evaluator: abortingEvaluator,
    candidates: [c0, c1],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'on' }),
    task: makeTask(),
    signal: controller.signal,
  })
  assert.equal(cancelled.mode, 'manual')
  assert.equal(
    cancelled.explanation,
    'Jev routing was cancelled. Use the deterministic roster.',
  )

  const throwingEvaluator: RoutingJudgmentEvaluator = async () => {
    throw new Error('boom')
  }
  const failed = await pickRoutingModel({
    evaluator: throwingEvaluator,
    candidates: [c0, c1],
    dropped: DROPPED,
    policy: makePolicy({ mode: 'on' }),
    task: makeTask(),
  })
  assert.equal(failed.mode, 'manual')
  assert.equal(
    failed.explanation,
    'Jev routing failed. Use the deterministic roster.',
  )
})
