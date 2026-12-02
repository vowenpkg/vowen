import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  RoutingAvailability,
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

const { ROUTING_HARNESSES, ROUTING_MODELS } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/catalog.mts')
const { ROUTING_QUESTION_KEY } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/request.mts')
const { routeAvailableTask, routeTask } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/service.mts')

test.after(() => {
  hooks.deregister()
})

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

function makePolicy(overrides: Partial<RoutingPolicy> = {}): RoutingPolicy {
  return {
    mode: 'on',
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
    allowedProviders: ['fireworks-ai', 'openai', 'synthetic'],
    allowNetwork: false,
    allowWrite: true,
    requireIsolation: false,
    requireIndependentReview: false,
    requireSoaked: false,
    requireConcurrencyCapacity: false,
    ...overrides,
  }
}

test('routeTask probes harnesses and models then delegates to routeAvailableTask', async () => {
  const fireworksModels = ROUTING_MODELS.filter(
    model => model.provider === 'fireworks-ai',
  )
  assert.ok(fireworksModels.length >= 2)

  const selectedModel = fireworksModels[0]!.id
  const evaluator: RoutingJudgmentEvaluator = async req => {
    const labels = Object.keys(req.questions[ROUTING_QUESTION_KEY].criteria)
    const probabilities = Object.fromEntries(
      labels.map((label, index) => [
        label,
        index === 0 ? 0.9 : 0.1 / (labels.length - 1),
      ]),
    )
    return {
      ok: true,
      answers: {
        [ROUTING_QUESTION_KEY]: {
          type: 'choice',
          choice: labels[0]!,
          confidence: 0.9,
          probabilities,
        },
      },
      receipt: {
        costStatus: 'unavailable',
        model: 'judge-1',
        usage: { inputTokens: 80, outputTokens: 12 },
        usageStatus: 'provider-reported',
      },
    }
  }

  const probedHarnesses: string[] = []
  const probedModels: string[] = []

  const decision = await routeTask({
    evaluator,
    policy: makePolicy(),
    probe: async harness => {
      probedHarnesses.push(harness.id)
      return harness.id === 'opencode'
        ? {
            installed: true,
            authenticated: true,
            capabilities: ['read', 'write', 'command', 'network'],
            networkAccess: 'optional',
          }
        : { installed: false, authenticated: false }
    },
    modelProbe: async model => {
      probedModels.push(model.id)
      return {
        available: model.provider === 'fireworks-ai',
        contextWindow: 256_000,
        inputCostPerMtok: 0.5,
      }
    },
    task: makeTask(),
  })

  assert.equal(probedHarnesses.length, ROUTING_HARNESSES.length)
  assert.equal(probedModels.length, ROUTING_MODELS.length)
  assert.equal(decision.mode, 'picked')
  assert.equal(decision.selected, `opencode:${selectedModel}`)
})

test('routeAvailableTask returns no-eligible-candidate when availability eliminates all candidates', async () => {
  const emptyAvailability: RoutingAvailability = {
    harnesses: new Map(),
    models: new Map(),
  }
  const decision = await routeAvailableTask({
    availability: emptyAvailability,
    policy: makePolicy({ mode: 'off' }),
    task: makeTask(),
  })
  assert.equal(decision.mode, 'no-eligible-candidate')
  assert.equal(decision.eligible.length, 0)
  assert.equal(decision.dropped.length, ROUTING_MODELS.length)
})
