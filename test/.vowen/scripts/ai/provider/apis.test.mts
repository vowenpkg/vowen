import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PROVIDER_APIS,
  providerModelIsSelectable,
} from '../../../../../.vowen/scripts/ai/provider/apis.mts'
import {
  GAUGE_PROVIDERS,
  PROVIDER_FIREWORKS,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'

import type { GaugeProvider } from '../../../../../.vowen/scripts/spend/offload.mts'

describe('provider-apis', () => {
  it('exposes OpenAI-compatible endpoints and credentials for Fireworks and Synthetic', () => {
    assert.deepEqual(PROVIDER_APIS, {
      'fireworks-ai': {
        baseUrl: 'https://api.fireworks.ai/inference/v1',
        credential: 'fireworksApiKey',
        opencodePrefix: 'fireworks-ai/',
      },
      synthetic: {
        baseUrl: 'https://api.synthetic.new/openai/v1',
        credential: 'syntheticApiKey',
        opencodePrefix: 'synthetic/',
      },
    })
    assert.equal(PROVIDER_APIS[PROVIDER_OPENAI], undefined)
  })

  it('reports selectability only for providers with an API entry', () => {
    assert.equal(providerModelIsSelectable(PROVIDER_FIREWORKS), true)
    assert.equal(providerModelIsSelectable(PROVIDER_SYNTHETIC), true)
    assert.equal(providerModelIsSelectable(PROVIDER_OPENAI), false)
    assert.equal(
      providerModelIsSelectable('unknown-provider' as GaugeProvider),
      false,
    )

    for (const provider of GAUGE_PROVIDERS) {
      assert.equal(
        providerModelIsSelectable(provider),
        PROVIDER_APIS[provider] !== undefined,
      )
    }
  })
})
