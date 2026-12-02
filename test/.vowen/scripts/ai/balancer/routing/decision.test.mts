import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  EligibilityDrop,
  RoutingCandidate,
  RoutingJudgment,
  RoutingPolicy,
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

const { decideRouting, manualRoutingDecision } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/decision.mts')
const { ROUTING_FALLBACK_DESTINATIONS } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/catalog.mts')

const BASE_POLICY: RoutingPolicy = {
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
}

function makeCandidate(id: string): RoutingCandidate {
  return {
    harness: {
      hybrid: true,
      id: 'opencode',
      probe: 'opencode',
    },
    id,
    model: {
      allowedHarnesses: ['opencode'],
      catalogPriority: 0,
      id: id.split(':')[1] ?? id,
      provider: 'fireworks-ai',
      requiredCapabilities: [],
      suitable: 'general',
      unsuitable: 'restricted',
    },
  }
}

const DROPPED: readonly EligibilityDrop[] = [
  { candidateId: 'codex:gpt-6-luna', reasons: ['harness-unavailable'] },
]

function makeJudgment(
  overrides: Partial<RoutingJudgment> = {},
): RoutingJudgment {
  return {
    choices: [],
    confidence: 0.85,
    costStatus: 'estimated',
    durationMs: 42,
    estimatedCostUsd: 0.001,
    inputTokens: 100,
    model: { id: 'judge-1', provider: 'openai' },
    outputTokens: 20,
    requestId: 'req-123',
    ...overrides,
  }
}

test('manualRoutingDecision handles empty and non-empty eligible lists', () => {
  const noEligible = manualRoutingDecision(
    [],
    DROPPED,
    BASE_POLICY,
    'Nothing eligible',
  )
  assert.equal(noEligible.mode, 'no-eligible-candidate')
  assert.deepEqual(noEligible.eligible, [])
  assert.equal(noEligible.fallbackDestinations, ROUTING_FALLBACK_DESTINATIONS)
  assert.equal(noEligible.explanation, 'Nothing eligible')
  assert.equal(noEligible.costStatus, 'unavailable')

  const eligible = [makeCandidate('opencode:m1')]
  const manual = manualRoutingDecision(
    eligible,
    DROPPED,
    { ...BASE_POLICY, mode: 'shadow' },
    'Manual fallback',
  )
  assert.equal(manual.mode, 'manual')
  assert.equal(manual.rolloutMode, 'shadow')
  assert.deepEqual(manual.eligible, ['opencode:m1'])
  assert.equal(manual.baselineSelection, 'current')
})

test('decideRouting picks candidate when distribution, confidence, and margin pass policy', () => {
  const candidates = [
    makeCandidate('opencode:b'),
    makeCandidate('opencode:a'),
    makeCandidate('opencode:c'),
  ]
  const decision = decideRouting(
    makeJudgment({
      choices: [
        { id: 'opencode:c', probability: 0.1 },
        { id: 'opencode:b', probability: 0.1 },
        { id: 'opencode:a', probability: 0.795 },
      ],
      confidence: 0.8,
    }),
    candidates,
    DROPPED,
    BASE_POLICY,
  )

  assert.equal(decision.mode, 'picked')
  assert.equal(decision.selected, 'opencode:a')
  assert.match(decision.explanation, /^Selected opencode:a /)
  assert.deepEqual(
    decision.distribution.map(c => c.id),
    ['opencode:a', 'opencode:b', 'opencode:c'],
  )
  assert.equal(decision.requestId, 'req-123')
  assert.deepEqual(decision.usage, { inputTokens: 100, outputTokens: 20 })
  assert.equal(decision.estimatedCostUsd, 0.001)

  const single = decideRouting(
    makeJudgment({
      choices: [{ id: 'opencode:only', probability: 1 }],
      confidence: 0.7,
    }),
    [makeCandidate('opencode:only')],
    [],
    BASE_POLICY,
  )
  assert.equal(single.mode, 'picked')
  assert.equal(single.selected, 'opencode:only')
  assert.equal(single.margin, 1)
})

test('decideRouting returns indeterminate for invalid distributions or unmet thresholds', () => {
  const two = [makeCandidate('opencode:a'), makeCandidate('opencode:b')]

  const badDistributions: RoutingJudgment[] = [
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.8 },
        { id: 'opencode:unknown', probability: 0.2 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.5 },
        { id: 'opencode:a', probability: 0.5 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: Number.NaN },
        { id: 'opencode:b', probability: 0.5 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: -0.1 },
        { id: 'opencode:b', probability: 1.1 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 1.2 },
        { id: 'opencode:b', probability: 0 },
      ],
    }),
    makeJudgment({
      choices: [{ id: 'opencode:a', probability: 1 }],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.6 },
        { id: 'opencode:b', probability: 0.2 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.55 },
        { id: 'opencode:b', probability: 0.45 },
      ],
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.8 },
        { id: 'opencode:b', probability: 0.2 },
      ],
      confidence: Number.NaN,
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.8 },
        { id: 'opencode:b', probability: 0.2 },
      ],
      confidence: -0.1,
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.8 },
        { id: 'opencode:b', probability: 0.2 },
      ],
      confidence: 1.5,
    }),
    makeJudgment({
      choices: [
        { id: 'opencode:a', probability: 0.8 },
        { id: 'opencode:b', probability: 0.2 },
      ],
      confidence: 0.5,
    }),
  ]

  for (const judgment of badDistributions) {
    const decision = decideRouting(judgment, two, DROPPED, BASE_POLICY)
    assert.equal(decision.mode, 'indeterminate')
    assert.equal(decision.selected, undefined)
    assert.equal(
      decision.explanation,
      'The result did not meet distribution, confidence, or margin policy.',
    )
  }

  const empty = decideRouting(
    makeJudgment({ choices: [], confidence: 0.9 }),
    [],
    DROPPED,
    BASE_POLICY,
  )
  assert.equal(empty.mode, 'indeterminate')
  assert.equal(empty.margin, 0)
})
