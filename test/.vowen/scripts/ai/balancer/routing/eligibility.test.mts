import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  HarnessAvailability,
  ModelAvailability,
  RoutingAvailability,
  RoutingCandidate,
  RoutingPolicy,
  TaskDescriptor,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href

registerHooks({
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

const { eligibleRoutingCandidates, ROUTING_CONTEXT_MINIMUM_TOKENS } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/eligibility.mts')

function makeCandidate(
  overrides: Partial<RoutingCandidate['model']> = {},
): RoutingCandidate {
  const harnessId = overrides.allowedHarnesses?.[0] ?? 'opencode'
  const modelId = overrides.id ?? 'model-a'
  return {
    harness: {
      hybrid: harnessId === 'opencode',
      id: harnessId,
      probe: harnessId,
    },
    id: `${harnessId}:${modelId}`,
    model: {
      allowedHarnesses: [harnessId],
      catalogPriority: 0,
      id: modelId,
      provider: 'fireworks-ai',
      requiredCapabilities: [],
      suitable: 'general',
      unsuitable: 'restricted',
      ...overrides,
    },
  }
}

function makeTask(overrides: Partial<TaskDescriptor> = {}): TaskDescriptor {
  return {
    access: 'read',
    blastRadius: 'local',
    breadth: 'one-file',
    capabilities: ['read'],
    category: 'review',
    context: 'small',
    duration: 'short',
    independentAuthorship: false,
    network: 'optional',
    repositoryRules: false,
    reversibility: 'reversible',
    taskClass: 'mechanical',
    ...overrides,
  }
}

function makePolicy(overrides: Partial<RoutingPolicy> = {}): RoutingPolicy {
  return {
    allowNetwork: false,
    allowWrite: true,
    allowedProviders: ['fireworks-ai', 'openai', 'synthetic'],
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
    mode: 'on',
    requireConcurrencyCapacity: false,
    requireIndependentReview: false,
    requireIsolation: false,
    requireSoaked: false,
    ...overrides,
  }
}

function makeAvailability(
  harness: HarnessAvailability | undefined,
  model: ModelAvailability | undefined,
  candidate: RoutingCandidate,
): RoutingAvailability {
  return {
    harnesses: new Map(harness ? [[candidate.harness.id, harness]] : []),
    models: new Map(model ? [[candidate.model.id, model]] : []),
  }
}

test('eligibleRoutingCandidates admits fully compliant candidates and exposes context minimums', () => {
  assert.deepEqual(ROUTING_CONTEXT_MINIMUM_TOKENS, {
    large: 512_000,
    medium: 128_000,
    small: 0,
  })

  const candidate = makeCandidate({ requiredCapabilities: ['read'] })
  const availability = makeAvailability(
    {
      activeRuns: 1,
      authenticated: true,
      capabilities: ['read', 'write', 'network'],
      concurrencyLimit: 2,
      independentReview: true,
      installed: true,
      isolation: true,
      maxDuration: 'long',
      networkAccess: 'optional',
    },
    {
      available: true,
      contextWindow: 512_000,
      inputCostPerMtok: 0.5,
      soaked: true,
    },
    candidate,
  )

  const res = eligibleRoutingCandidates(
    [candidate],
    availability,
    makeTask({
      access: 'write',
      capabilities: ['read', 'write'],
      context: 'large',
      duration: 'long',
      independentAuthorship: true,
      network: 'required',
    }),
    makePolicy({
      allowNetwork: true,
      allowWrite: true,
      maxInputCostPerMtok: 1,
      requireConcurrencyCapacity: true,
      requireIndependentReview: true,
      requireIsolation: true,
      requireSoaked: true,
    }),
  )

  assert.deepEqual(res.eligible, [candidate])
  assert.deepEqual(res.dropped, [])
})

test('eligibleRoutingCandidates reports availability, provider, access, and network reasons', () => {
  const candidate = makeCandidate()

  const missingAll = eligibleRoutingCandidates(
    [candidate],
    { harnesses: new Map(), models: new Map() },
    makeTask({ access: 'write', network: 'required' }),
    makePolicy({
      allowedProviders: ['openai'],
      allowNetwork: false,
      allowWrite: false,
      requireSoaked: true,
    }),
  )
  assert.equal(missingAll.eligible.length, 0)
  assert.deepEqual(missingAll.dropped[0]?.reasons, [
    'harness-unavailable',
    'harness-unauthenticated',
    'model-unavailable',
    'model-unsoaked',
    'provider-denied',
    'write-denied',
    'network-denied',
    'network-access-unknown',
    'capability-write',
    'capability-network',
    'capability-read',
  ])

  const netForbidden = eligibleRoutingCandidates(
    [candidate],
    makeAvailability(
      {
        authenticated: true,
        capabilities: ['read'],
        installed: true,
        networkAccess: 'required',
      },
      { available: true },
      candidate,
    ),
    makeTask({ network: 'forbidden' }),
    makePolicy(),
  )
  assert.deepEqual(netForbidden.dropped[0]?.reasons, ['network-forbidden'])

  const netUnavailable = eligibleRoutingCandidates(
    [candidate],
    makeAvailability(
      {
        authenticated: true,
        capabilities: ['read', 'network'],
        installed: true,
        networkAccess: 'none',
      },
      { available: true },
      candidate,
    ),
    makeTask({ network: 'required' }),
    makePolicy({ allowNetwork: true }),
  )
  assert.deepEqual(netUnavailable.dropped[0]?.reasons, ['network-unavailable'])
})

test('eligibleRoutingCandidates reports separation, cost, concurrency, capability, and capacity reasons', () => {
  const candidate = makeCandidate({
    requiredCapabilities: ['unknown-model-cap' as never],
  })

  const droppedOne = eligibleRoutingCandidates(
    [candidate],
    makeAvailability(
      {
        activeRuns: 2,
        authenticated: true,
        capabilities: ['read', 'write'],
        concurrencyLimit: 2,
        independentReview: false,
        installed: true,
        isolation: false,
        maxDuration: 'short',
      },
      {
        available: true,
        contextWindow: 64_000,
        inputCostPerMtok: 2.5,
      },
      candidate,
    ),
    makeTask({
      capabilities: ['read', 'custom-cap'],
      context: 'medium',
      duration: 'medium',
      independentAuthorship: true,
    }),
    makePolicy({
      maxInputCostPerMtok: 1,
      requireConcurrencyCapacity: true,
      requireIsolation: true,
    }),
  )
  assert.deepEqual(droppedOne.dropped[0]?.reasons, [
    'isolation-required',
    'independent-review-required',
    'independent-write-not-isolated',
    'cost-denied',
    'concurrency-exhausted',
    'unknown-capability-custom-cap',
    'unknown-capability-unknown-model-cap',
    'context-too-small',
    'duration-too-short',
  ])

  const unknownStats = eligibleRoutingCandidates(
    [makeCandidate()],
    makeAvailability(
      {
        activeRuns: -1,
        authenticated: true,
        capabilities: ['read'],
        concurrencyLimit: 0,
        independentReview: false,
        installed: true,
      },
      {
        available: true,
        contextWindow: 0,
      },
      makeCandidate(),
    ),
    makeTask({ context: 'large', duration: 'long' }),
    makePolicy({
      maxInputCostPerMtok: 1,
      requireConcurrencyCapacity: true,
      requireIndependentReview: true,
    }),
  )
  assert.deepEqual(unknownStats.dropped[0]?.reasons, [
    'independent-review-required',
    'cost-unknown',
    'concurrency-unknown',
    'context-unknown',
    'duration-unknown',
  ])

  const undefinedConcurrency = eligibleRoutingCandidates(
    [makeCandidate()],
    makeAvailability(
      {
        authenticated: true,
        capabilities: ['read'],
        installed: true,
      },
      { available: true },
      makeCandidate(),
    ),
    makeTask(),
    makePolicy({ requireConcurrencyCapacity: true }),
  )
  assert.deepEqual(undefinedConcurrency.dropped[0]?.reasons, [
    'concurrency-unknown',
  ])
})
