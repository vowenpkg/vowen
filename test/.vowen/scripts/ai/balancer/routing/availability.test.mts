import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  detectHarnessAvailability,
  detectRoutingAvailability,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/availability.mts'
import type {
  HarnessAvailability,
  HarnessRecord,
  ModelAvailability,
  ModelPolicy,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

const HARNESSES: readonly HarnessRecord[] = [
  { hybrid: false, id: 'claude', probe: 'claude' },
  { hybrid: true, id: 'codex', probe: 'codex' },
]

const MODELS: readonly ModelPolicy[] = [
  {
    allowedHarnesses: ['claude'],
    catalogPriority: 1,
    id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
    provider: 'fireworks-ai',
    requiredCapabilities: ['read'],
    suitable: 'complex tasks',
    unsuitable: 'images',
  },
  {
    allowedHarnesses: ['codex'],
    catalogPriority: 2,
    id: 'gpt-6.1-terra',
    provider: 'openai',
    requiredCapabilities: ['read', 'write'],
    suitable: 'coding',
    unsuitable: 'none',
  },
]

describe('routing/availability', () => {
  it('detectHarnessAvailability returns an empty map when given no harnesses', async () => {
    let called = false
    const result = await detectHarnessAvailability([], async () => {
      called = true
      return { authenticated: true, installed: true }
    })

    assert.equal(called, false)
    assert.equal(result.size, 0)
  })

  it('detectHarnessAvailability probes all harnesses and maps results by id', async () => {
    const seen: string[] = []
    const availabilityById: Record<string, HarnessAvailability> = {
      claude: {
        activeRuns: 1,
        authenticated: true,
        capabilities: ['read', 'write'],
        concurrencyLimit: 4,
        independentReview: true,
        installed: true,
        isolation: true,
        maxDuration: 'long',
        networkAccess: 'optional',
        version: '2.1.0',
      },
      codex: {
        authenticated: false,
        installed: false,
      },
    }

    const result = await detectHarnessAvailability(HARNESSES, async harness => {
      seen.push(harness.id)
      return availabilityById[harness.id]!
    })

    assert.deepEqual(seen, ['claude', 'codex'])
    assert.equal(result.size, 2)
    assert.deepEqual(result.get('claude'), availabilityById['claude'])
    assert.deepEqual(result.get('codex'), availabilityById['codex'])
  })

  it('detectRoutingAvailability probes harnesses and models together and returns maps for both', async () => {
    const modelResults: Record<string, ModelAvailability> = {
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro': {
        available: true,
        contextWindow: 128_000,
        inputCostPerMtok: 0.5,
        soaked: true,
      },
      'gpt-6.1-terra': {
        available: false,
        soaked: false,
      },
    }

    const result = await detectRoutingAvailability(
      HARNESSES,
      MODELS,
      async harness => ({
        authenticated: harness.id === 'claude',
        installed: true,
      }),
      async model => modelResults[model.id]!,
    )

    assert.deepEqual(result.harnesses.get('claude'), {
      authenticated: true,
      installed: true,
    })
    assert.deepEqual(result.harnesses.get('codex'), {
      authenticated: false,
      installed: true,
    })
    assert.deepEqual(
      result.models.get(
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
      ),
      modelResults['fireworks-ai/accounts/fireworks/models/deepseek-v4-pro'],
    )
    assert.deepEqual(
      result.models.get('gpt-6.1-terra'),
      modelResults['gpt-6.1-terra'],
    )
  })

  it('detectRoutingAvailability handles empty inputs and propagates probe errors', async () => {
    const empty = await detectRoutingAvailability(
      [],
      [],
      async () => ({ authenticated: true, installed: true }),
      async () => ({ available: true }),
    )
    assert.equal(empty.harnesses.size, 0)
    assert.equal(empty.models.size, 0)

    await assert.rejects(
      detectRoutingAvailability(
        HARNESSES,
        MODELS,
        async () => ({ authenticated: true, installed: true }),
        async () => {
          throw new Error('probe failed')
        },
      ),
      { message: 'probe failed' },
    )
  })
})
