import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GaugeProvider } from '../../../../../.vowen/scripts/spend/offload.mts'

interface ModelCatalogMockState {
  storedSelection: Record<string, unknown>
}

const MOCK_KEY = Symbol.for('vowen.ai.model-catalog.test.mocks')
const mockState: ModelCatalogMockState = {
  storedSelection: {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model/catalog.mts'),
).href
const DB_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'state/db.mts')).href
const MOCK_QUERY = '?model-catalog-mock=1'

const DB_WRAPPER = `
const state = globalThis[Symbol.for('vowen.ai.model-catalog.test.mocks')]
export function readOffloadModelSelection() {
  return state.storedSelection
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === DB_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${DB_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: DB_WRAPPER,
      }
    }
    return nextLoad(url, context)
  },
})

const { MODEL_CATALOG, readModelSelection, selectedModel } =
  await import('../../../../../.vowen/scripts/ai/model/catalog.mts')
const {
  GAUGE_PROVIDERS,
  PROVIDER_FIREWORKS,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} = await import('../../../../../.vowen/scripts/spend/offload.mts')

describe('model-catalog', () => {
  beforeEach(() => {
    mockState.storedSelection = {}
  })

  it('defines defaults and model lists for every gauge provider', () => {
    for (const provider of GAUGE_PROVIDERS) {
      const catalog = MODEL_CATALOG[provider]
      assert.ok(catalog.defaultId.length > 0)
      assert.ok(catalog.models.length > 0)
      assert.ok(catalog.models.some(m => m.id === catalog.defaultId))
    }
    assert.ok(
      MODEL_CATALOG[PROVIDER_FIREWORKS].models.some(
        m => m.readsImages === true,
      ),
    )
    assert.ok(
      MODEL_CATALOG[PROVIDER_SYNTHETIC].models.some(
        m => m.readsImages === true,
      ),
    )
  })

  it('reads only valid non-blocked selections for known gauge providers', () => {
    mockState.storedSelection = {
      [PROVIDER_FIREWORKS]:
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
      [PROVIDER_OPENAI]: '',
      [PROVIDER_SYNTHETIC]: 'moonshot/kimi-k2',
      'unknown-provider': 'some/model',
    }
    assert.deepEqual(readModelSelection(), {
      [PROVIDER_FIREWORKS]:
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
    })

    mockState.storedSelection = {
      [PROVIDER_FIREWORKS]: 123,
      [PROVIDER_OPENAI]: 'gpt-6-sol',
      [PROVIDER_SYNTHETIC]: 'synthetic/hf:zai-org/GLM-5.2',
    }
    assert.deepEqual(readModelSelection(), {
      [PROVIDER_OPENAI]: 'gpt-6-sol',
      [PROVIDER_SYNTHETIC]: 'synthetic/hf:zai-org/GLM-5.2',
    })
  })

  it('returns selected model or falls back to default on missing, empty, or blocked ids', () => {
    mockState.storedSelection = {
      [PROVIDER_OPENAI]: 'gpt-6.1-terra',
    }
    assert.equal(selectedModel(PROVIDER_OPENAI), 'gpt-6.1-terra')
    assert.equal(
      selectedModel(PROVIDER_FIREWORKS),
      MODEL_CATALOG[PROVIDER_FIREWORKS].defaultId,
    )

    const explicit: Record<string, string> = {
      [PROVIDER_FIREWORKS]:
        'fireworks-ai/accounts/fireworks/models/gpt-oss-120b',
      [PROVIDER_OPENAI]: '',
      [PROVIDER_SYNTHETIC]: 'kimi-coding/k2',
    }
    assert.equal(
      selectedModel(PROVIDER_FIREWORKS, explicit),
      'fireworks-ai/accounts/fireworks/models/gpt-oss-120b',
    )
    assert.equal(
      selectedModel(PROVIDER_OPENAI, explicit),
      MODEL_CATALOG[PROVIDER_OPENAI].defaultId,
    )
    assert.equal(
      selectedModel(PROVIDER_SYNTHETIC, explicit),
      MODEL_CATALOG[PROVIDER_SYNTHETIC].defaultId,
    )
    assert.equal(
      selectedModel('openai' as GaugeProvider, {}),
      MODEL_CATALOG.openai.defaultId,
    )
  })
})
