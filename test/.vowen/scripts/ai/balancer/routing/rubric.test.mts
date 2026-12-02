import assert from 'node:assert/strict'
import test from 'node:test'

import { routingCriteria } from '../../../../../../.vowen/scripts/ai/balancer/routing/rubric.mts'
import type {
  RoutingCandidate,
  TaskDescriptor,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

function makeTask(overrides: Partial<TaskDescriptor> = {}): TaskDescriptor {
  return {
    category: 'implementation',
    access: 'write',
    capabilities: ['read', 'write'],
    network: 'optional',
    breadth: 'package',
    duration: 'medium',
    context: 'medium',
    taskClass: 'implementation',
    reversibility: 'reversible',
    blastRadius: 'local',
    repositoryRules: true,
    independentAuthorship: false,
    ...overrides,
  }
}

function makeCandidate(hybrid: boolean): RoutingCandidate {
  return {
    id: hybrid ? 'opencode:model-a' : 'codex:gpt-6-luna',
    harness: {
      id: hybrid ? 'opencode' : 'codex',
      probe: hybrid ? 'opencode' : 'codex',
      hybrid,
    },
    model: {
      id: hybrid ? 'model-a' : 'gpt-6-luna',
      provider: hybrid ? 'fireworks-ai' : 'openai',
      catalogPriority: hybrid ? 2 : 0,
      suitable: 'routine edits',
      unsuitable: 'long autonomous loops',
      allowedHarnesses: [hybrid ? 'opencode' : 'codex'],
      requiredCapabilities: ['read'],
    },
  }
}

test('routingCriteria formats candidate and task attributes consistently', () => {
  const hybridCriteria = routingCriteria(
    makeCandidate(true),
    makeTask({ taskClass: 'mechanical', duration: 'short' }),
  )
  assert.equal(
    hybridCriteria,
    'suitable=routine edits; unsuitable=long autonomous loops; catalogPriority=2; hybridHarness=true; taskClass=mechanical; duration=short',
  )

  const nonHybridCriteria = routingCriteria(
    makeCandidate(false),
    makeTask({ taskClass: 'contested-judgment', duration: 'long' }),
  )
  assert.equal(
    nonHybridCriteria,
    'suitable=routine edits; unsuitable=long autonomous loops; catalogPriority=0; hybridHarness=false; taskClass=contested-judgment; duration=long',
  )
})
