import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GaugeProvider } from '../../../../../.vowen/scripts/spend/offload.mts'

interface ProviderModelsMockState {
  readCatalogCredential?:
    | ((id: string) => Promise<string | undefined>)
    | undefined
  writeCachedModelIds?:
    | ((provider: GaugeProvider, ids: readonly string[]) => void)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.provider-models.test.mocks')
const mockState: ProviderModelsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const AI_DIR = path.join(SCRIPTS_DIR, 'ai')
const TARGET_URL = pathToFileURL(path.join(AI_DIR, 'provider/models.mts')).href
const CACHE_URL = pathToFileURL(path.join(AI_DIR, 'model/list-cache.mts')).href
const CREDS_URL = pathToFileURL(
  path.join(AI_DIR, 'provider/credentials.mts'),
).href
const RESOLVE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/resolve.mts'),
).href
const MOCK_QUERY = '?provider-models-mock=1'

const CACHE_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.provider-models.test.mocks')]
export function writeCachedModelIds(provider, ids) {
  state.writeCachedModelIds?.(provider, ids)
}
`

const RESOLVE_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.provider-models.test.mocks')]
export async function readCatalogCredential(id) {
  if (state.readCatalogCredential) {
    return await state.readCatalogCredential(id)
  }
  return undefined
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CACHE_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    if (context.parentURL === CREDS_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RESOLVE_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CACHE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CACHE_WRAPPER_SOURCE,
      }
    }
    if (url === `${RESOLVE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: RESOLVE_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  MODELS_TIMEOUT_MS,
  PROVIDER_APIS,
  listProviderModels,
  modelFamily,
  parseModelList,
  providerModelIsSelectable,
  sortByFamily,
} = await import('../../../../../.vowen/scripts/ai/provider/models.mts')
const { PROVIDER_FIREWORKS, PROVIDER_OPENAI, PROVIDER_SYNTHETIC } =
  await import('../../../../../.vowen/scripts/spend/offload.mts')

describe('provider-models', () => {
  beforeEach(() => {
    mockState.readCatalogCredential = undefined
    mockState.writeCachedModelIds = undefined
  })

  it('exports timeout constant and re-exports provider API helpers', () => {
    assert.equal(MODELS_TIMEOUT_MS, 3000)
    assert.equal(typeof PROVIDER_APIS[PROVIDER_FIREWORKS], 'object')
    assert.equal(providerModelIsSelectable(PROVIDER_FIREWORKS), true)
    assert.equal(providerModelIsSelectable(PROVIDER_OPENAI), false)
  })

  it('extracts lowercase model families and falls back when leading token has digits', () => {
    assert.equal(
      modelFamily('accounts/fireworks/models/deepseek-v4-flash-0731'),
      'deepseek',
    )
    assert.equal(modelFamily('hf:zai-org/GLM-5.2'), 'glm')
    assert.equal(modelFamily('hf:openai/gpt-oss-120b'), 'gpt-oss')
    assert.equal(modelFamily('provider/4o-mini'), '4o-mini')
    assert.equal(modelFamily(''), '')
  })

  it('sorts model ids by family then lexicographically without mutating input', () => {
    const input = [
      'hf:zai-org/GLM-5.2',
      'accounts/fireworks/models/deepseek-v4-pro',
      'hf:zai-org/GLM-4.7',
      'accounts/fireworks/models/deepseek-v4-flash',
      'accounts/fireworks/models/deepseek-v4-flash',
    ]
    const sorted = sortByFamily(input)
    assert.deepEqual(sorted, [
      'accounts/fireworks/models/deepseek-v4-flash',
      'accounts/fireworks/models/deepseek-v4-flash',
      'accounts/fireworks/models/deepseek-v4-pro',
      'hf:zai-org/GLM-4.7',
      'hf:zai-org/GLM-5.2',
    ])
    assert.equal(input[0], 'hf:zai-org/GLM-5.2')
  })

  it('parses OpenAI-compatible model lists and filters malformed or blocked entries', () => {
    assert.equal(parseModelList(null), undefined)
    assert.equal(parseModelList('not-an-object'), undefined)
    assert.equal(parseModelList({}), undefined)
    assert.equal(parseModelList({ data: 'not-an-array' }), undefined)

    assert.equal(
      parseModelList({
        data: [
          null,
          'string-entry',
          {},
          { id: '' },
          { id: 42 },
          { id: 'accounts/fireworks/models/kimi-k2p7-code' },
          { id: 'moonshotai/kimi-k2' },
        ],
      }),
      undefined,
    )

    assert.deepEqual(
      parseModelList({
        data: [
          null,
          { id: '' },
          { id: 'accounts/fireworks/models/kimi-k2p7-code' },
          { id: 'hf:zai-org/GLM-5.2' },
          { id: 'accounts/fireworks/models/deepseek-v4-flash' },
        ],
      }),
      ['accounts/fireworks/models/deepseek-v4-flash', 'hf:zai-org/GLM-5.2'],
    )
  })

  it('returns undefined when provider is unselectable or credential is missing', async () => {
    let fetchCalled = false
    const fakeFetch = (async () => {
      fetchCalled = true
      throw new Error('should not be called')
    }) as typeof fetch

    assert.equal(
      await listProviderModels(PROVIDER_OPENAI, fakeFetch),
      undefined,
    )
    assert.equal(fetchCalled, false)

    mockState.readCatalogCredential = async () => undefined
    assert.equal(
      await listProviderModels(PROVIDER_FIREWORKS, fakeFetch),
      undefined,
    )
    assert.equal(fetchCalled, false)
  })

  it('fetches, prefixes, and caches models on ok response and handles failures', async t => {
    const cached: Array<{ ids: readonly string[]; provider: GaugeProvider }> =
      []
    mockState.readCatalogCredential = async id =>
      id === 'fireworks-api-key' ? 'fw-secret' : 'syn-secret'
    mockState.writeCachedModelIds = (provider, ids) => {
      cached.push({ ids, provider })
    }

    const seenRequests: Array<{ init?: RequestInit | undefined; url: string }> =
      []
    const okFetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      seenRequests.push({ init, url: String(input) })
      return new Response(
        JSON.stringify({
          data: [
            { id: 'hf:zai-org/GLM-5.2' },
            { id: 'accounts/fireworks/models/deepseek-v4-flash' },
          ],
        }),
        { status: 200 },
      )
    }) as typeof fetch

    const models = await listProviderModels(PROVIDER_FIREWORKS, okFetch)
    assert.deepEqual(models, [
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash',
      'fireworks-ai/hf:zai-org/GLM-5.2',
    ])
    assert.equal(seenRequests.length, 1)
    assert.equal(
      seenRequests[0]?.url,
      'https://api.fireworks.ai/inference/v1/models',
    )
    assert.deepEqual(seenRequests[0]?.init?.headers, {
      authorization: 'Bearer fw-secret',
    })
    assert.ok(seenRequests[0]?.init?.signal instanceof AbortSignal)
    assert.deepEqual(cached, [
      {
        ids: [
          'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash',
          'fireworks-ai/hf:zai-org/GLM-5.2',
        ],
        provider: PROVIDER_FIREWORKS,
      },
    ])

    // Non-ok response returns undefined without caching.
    const notOkFetch = (async () =>
      new Response('nope', { status: 500 })) as typeof fetch
    assert.equal(
      await listProviderModels(PROVIDER_SYNTHETIC, notOkFetch),
      undefined,
    )
    assert.equal(cached.length, 1)

    // Unrecognized JSON payload returns undefined without caching.
    const badShapeFetch = (async () =>
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
      })) as typeof fetch
    assert.equal(
      await listProviderModels(PROVIDER_SYNTHETIC, badShapeFetch),
      undefined,
    )
    assert.equal(cached.length, 1)

    // Network/JSON errors are caught and return undefined.
    const throwingFetch = (async () => {
      throw new Error('offline')
    }) as typeof fetch
    assert.equal(
      await listProviderModels(PROVIDER_SYNTHETIC, throwingFetch),
      undefined,
    )

    // Default fetch parameter delegates to globalThis.fetch.
    const globalFetchMock = mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'hf:openai/gpt-oss-120b' }] }),
          {
            status: 200,
          },
        ),
    )
    t.after(() => {
      globalFetchMock.mock.restore()
    })
    assert.deepEqual(await listProviderModels(PROVIDER_SYNTHETIC), [
      'synthetic/hf:openai/gpt-oss-120b',
    ])
  })
})
