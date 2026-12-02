import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterOpenCodeV1Models,
  filterOpenCodeV2Models,
} from '../../../../../../.vowen/scripts/ai/balancer/opencode/models.mts'
import type { BalancerSettings } from '../../../../../../.vowen/scripts/ai/balancer/launch/settings.mts'

test('filterOpenCodeV1Models blacklists blocked models and preserves existing settings', () => {
  const config: BalancerSettings = {
    provider: {
      'clean-provider': {
        models: {
          sonnet: { name: 'Sonnet' },
        },
      },
      'merged-provider': {
        blacklist: ['already-blocked', 123, null, 'kimi-by-key'],
        custom: true,
        models: {
          'by-family': { family: 'kimicode' },
          'by-name': { name: 'Kimi Coding' },
        },
      },
      removed: {
        models: {
          'kimi-removed': { name: 'Kimi' },
        },
      },
    },
  }

  const settings: BalancerSettings[] = [
    {
      provider: {
        'merged-provider': {
          models: {
            allowed: { name: 'Allowed' },
            'by-id': { id: 'moonshot-v1' },
            'by-model-id': { modelID: 'moonshotai/v1' },
            'kimi-by-key': { name: 'Plain' },
          },
        },
        'no-blacklist-provider': {
          models: {
            'moonshot-only': { name: 'Clean' },
          },
        },
      },
    },
  ]

  filterOpenCodeV1Models(config, settings, {
    removedProviders: new Set(['removed']),
  })

  const provider = config['provider'] as Record<string, Record<string, unknown>>
  assert.equal(provider['clean-provider']?.['blacklist'], undefined)
  assert.deepEqual(provider['removed']?.['blacklist'], undefined)

  assert.equal(provider['merged-provider']?.['custom'], true)
  assert.deepEqual(provider['merged-provider']?.['blacklist'], [
    'already-blocked',
    'kimi-by-key',
    'by-id',
    'by-model-id',
    'by-family',
    'by-name',
  ])
  assert.deepEqual(provider['no-blacklist-provider']?.['blacklist'], [
    'moonshot-only',
  ])

  // Default options branch (no 3rd argument)
  const simpleConfig: BalancerSettings = {
    provider: {
      fw: {
        models: {
          'kimi-k2': {},
        },
      },
    },
  }
  filterOpenCodeV1Models(simpleConfig, [])
  assert.deepEqual(
    (simpleConfig['provider'] as Record<string, Record<string, unknown>>)[
      'fw'
    ]?.['blacklist'],
    ['kimi-k2'],
  )
})

test('filterOpenCodeV2Models disables blocked provider and model entries', () => {
  const config: BalancerSettings = {
    providers: {
      clean: {
        models: {
          allowed: { name: 'Allowed' },
        },
      },
      mixed: {
        extra: 'keep',
        models: {
          'by-family': { family: 'kimicode', temp: 0.2 },
          'kept-model': { name: 'Kept' },
        },
      },
      removed: {
        models: {
          kimi: {},
        },
      },
    },
  }

  const settings: BalancerSettings[] = [
    {
      providers: {
        'kimi-by-provider-id': {
          models: {
            'any-model': { name: 'Clean' },
          },
        },
        mixed: {
          models: {
            'by-id': { id: 'moonshot-v1' },
            'by-model-id': { modelID: 'moonshotai/v1' },
            'by-name': { name: 'Kimi Coding' },
            'kimi-by-key': { name: 'Clean' },
          },
        },
        'reseller-canonical': {
          canonical: 'moonshot',
          models: {
            clean: { name: 'Clean' },
          },
        },
      },
    },
  ]

  filterOpenCodeV2Models(config, settings, {
    removedProviders: new Set(['removed']),
  })

  const providers = config['providers'] as Record<
    string,
    { extra?: unknown; models?: Record<string, Record<string, unknown>> }
  >
  assert.equal(providers['clean']?.models?.['allowed']?.['disabled'], undefined)
  assert.equal(providers['removed']?.models?.['kimi']?.['disabled'], undefined)
  assert.equal(providers['mixed']?.extra, 'keep')
  assert.deepEqual(providers['mixed']?.models, {
    'by-family': { disabled: true, family: 'kimicode', temp: 0.2 },
    'by-id': { disabled: true },
    'by-model-id': { disabled: true },
    'by-name': { disabled: true },
    'kept-model': { name: 'Kept' },
    'kimi-by-key': { disabled: true },
  })
  assert.deepEqual(providers['kimi-by-provider-id']?.models, {
    'any-model': { disabled: true },
  })
  assert.deepEqual(providers['reseller-canonical']?.models, {
    clean: { disabled: true },
  })

  // Default options branch (no 3rd argument)
  const simpleConfig: BalancerSettings = {
    providers: {
      fw: {
        models: {
          'moonshot-v1': {},
        },
      },
    },
  }
  filterOpenCodeV2Models(simpleConfig, [])
  assert.deepEqual(
    (
      simpleConfig['providers'] as Record<
        string,
        { models: Record<string, Record<string, unknown>> }
      >
    )['fw']?.models['moonshot-v1'],
    { disabled: true },
  )
})
