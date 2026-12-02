import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterOpenCodeCatalog,
  registerOpenCodeCatalogPolicy,
} from '../../../../../../.vowen/scripts/ai/balancer/opencode/catalog.mts'
import type { OpenCodeCatalogEditor } from '../../../../../../.vowen/scripts/ai/balancer/opencode/catalog.mts'

test('filterOpenCodeCatalog removes blocked entries across provider and model fields', () => {
  const removed: Array<{ model: string; provider: string }> = []
  const models = new Map<
    string,
    {
      family?: unknown
      id?: unknown
      modelID?: unknown
      name?: unknown
    }
  >([
    [
      'allowed-model',
      {
        family: 'claude',
        id: 'claude-sonnet-5',
        modelID: 'sonnet',
        name: 'Claude Sonnet',
      },
    ],
    ['kimi-k2', { family: 'open' }],
    ['m-id', { id: 'moonshot-v1' }],
    ['m-model-id', { modelID: 'moonshotai/v1' }],
    ['m-name', { name: 'Kimi Coding' }],
    ['m-family', { family: 'kimicode' }],
    [
      'non-string-fields',
      { family: 42, id: null, modelID: undefined, name: false },
    ],
  ])

  const catalog: OpenCodeCatalogEditor = {
    model: {
      remove(provider, model) {
        removed.push({ model, provider })
      },
    },
    provider: {
      list: () => [
        {
          models,
          provider: { canonical: 'opencode', id: 'opencode-zen' },
        },
        {
          models: new Map([['any-model', { name: 'Clean' }]]),
          provider: { canonical: 'moonshot', id: 'reseller-1' },
        },
        {
          models: new Map([['other-model', { name: 'Clean' }]]),
          provider: { id: 'kimi-direct' },
        },
        {
          models: new Map(),
          provider: { id: 'empty-provider' },
        },
      ],
    },
  }

  filterOpenCodeCatalog(catalog)

  assert.deepEqual(removed, [
    { model: 'kimi-k2', provider: 'opencode-zen' },
    { model: 'm-id', provider: 'opencode-zen' },
    { model: 'm-model-id', provider: 'opencode-zen' },
    { model: 'm-name', provider: 'opencode-zen' },
    { model: 'm-family', provider: 'opencode-zen' },
    { model: 'any-model', provider: 'reseller-1' },
    { model: 'other-model', provider: 'kimi-direct' },
  ])
})

test('registerOpenCodeCatalogPolicy registers filterOpenCodeCatalog and returns dispose', async () => {
  let capturedCallback: ((editor: OpenCodeCatalogEditor) => void) | undefined
  let disposed = false

  const dispose = await registerOpenCodeCatalogPolicy({
    async transform(callback) {
      capturedCallback = callback
      return {
        async dispose() {
          disposed = true
        },
      }
    },
  })

  assert.equal(capturedCallback, filterOpenCodeCatalog)
  assert.equal(disposed, false)
  await dispose()
  assert.equal(disposed, true)
})
