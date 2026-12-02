import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GaugeProvider } from '../../../../../.vowen/scripts/spend/offload.mts'

const LIST_MODELS_MOCK_KEY = Symbol.for('vowen.model-choices.test.listModels')
;(globalThis as Record<PropertyKey, unknown>)[LIST_MODELS_MOCK_KEY] =
  async () => undefined

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model/choices.mts'),
).href
const PROVIDER_MODELS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider/models.mts'),
).href
const MOCK_QUERY = '?model-choices-mock=1'

const WRAPPER_SOURCE = `
import { sortByFamily } from '${PROVIDER_MODELS_URL}'
export { sortByFamily }
export async function listProviderModels(provider) {
  return await globalThis[Symbol.for('vowen.model-choices.test.listModels')](provider)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PROVIDER_MODELS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PROVIDER_MODELS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  IMAGE_ASSESSOR_FALLBACK_MODEL,
  IMAGE_ASSESSOR_MODEL,
  MODEL_CATALOG,
  MODEL_EQUIVALENCE,
  MODEL_VISION_EQUIVALENCE,
  advanceModelSelection,
  cachedPickerRowsFor,
  equivalentModel,
  isKnownModel,
  livePickerRowsFor,
  modelReadsImages,
  nextIdAfter,
  pickerRowsFor,
  readModelSelection,
  roleForAnthropicFamily,
  selectedModel,
  visionEquivalentModel,
  writeModelSelection,
} = await import('../../../../../.vowen/scripts/ai/model/choices.mts')
const { writeCachedModelIds } =
  await import('../../../../../.vowen/scripts/ai/model/list-cache.mts')
const { closeVowenState } =
  await import('../../../../../.vowen/scripts/state/db.mts')

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-model-choices-test-'),
)
const originalStateDir = process.env['VOWEN_STATE_DIR']
let stateSeq = 0

function setMockListProviderModels(
  impl: (provider: GaugeProvider) => Promise<string[] | undefined>,
): void {
  ;(globalThis as Record<PropertyKey, unknown>)[LIST_MODELS_MOCK_KEY] = impl
}

after(() => {
  closeVowenState()
  if (originalStateDir === undefined) {
    delete process.env['VOWEN_STATE_DIR']
  } else {
    process.env['VOWEN_STATE_DIR'] = originalStateDir
  }
  rmSync(tempRoot, { force: true, recursive: true })
})

describe('model-choices', () => {
  beforeEach(() => {
    stateSeq += 1
    closeVowenState()
    process.env['VOWEN_STATE_DIR'] = path.join(tempRoot, `state-${stateSeq}`)
    setMockListProviderModels(async () => undefined)
  })

  afterEach(() => {
    closeVowenState()
  })

  it('maps Anthropic families to roles and cross-provider equivalents', () => {
    assert.equal(roleForAnthropicFamily('fable'), 'leading')
    assert.equal(roleForAnthropicFamily('opus'), 'reasoning')
    assert.equal(roleForAnthropicFamily('sonnet'), 'code')
    assert.equal(roleForAnthropicFamily('haiku'), 'fast')
    assert.equal(roleForAnthropicFamily('unknown'), undefined)

    assert.equal(
      equivalentModel('fable', 'fireworks-ai'),
      MODEL_EQUIVALENCE.leading['fireworks-ai'],
    )
    assert.equal(
      equivalentModel('opus', 'openai'),
      MODEL_EQUIVALENCE.reasoning.openai,
    )
    assert.equal(
      equivalentModel('sonnet', 'synthetic'),
      MODEL_EQUIVALENCE.code.synthetic,
    )
    assert.equal(
      equivalentModel('haiku', 'fireworks-ai'),
      MODEL_EQUIVALENCE.fast['fireworks-ai'],
    )
    assert.equal(equivalentModel('unknown', 'openai'), undefined)

    assert.equal(
      visionEquivalentModel('opus', 'fireworks-ai'),
      MODEL_VISION_EQUIVALENCE.reasoning['fireworks-ai'],
    )
    assert.equal(
      visionEquivalentModel('haiku', 'synthetic'),
      MODEL_VISION_EQUIVALENCE.fast.synthetic,
    )
    assert.equal(
      visionEquivalentModel('sonnet', 'openai'),
      MODEL_VISION_EQUIVALENCE.code.openai,
    )
    assert.equal(visionEquivalentModel('unknown', 'synthetic'), undefined)
  })

  it('identifies vision-capable models and assessor constants from the catalog', () => {
    assert.equal(
      IMAGE_ASSESSOR_MODEL,
      'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
    )
    assert.equal(IMAGE_ASSESSOR_FALLBACK_MODEL, 'synthetic/hf:Qwen/Qwen3.6-27B')

    assert.equal(modelReadsImages(IMAGE_ASSESSOR_MODEL), true)
    assert.equal(modelReadsImages(IMAGE_ASSESSOR_FALLBACK_MODEL), true)
    assert.equal(modelReadsImages('gpt-6-luna'), false)
    assert.equal(modelReadsImages('not-in-catalog'), false)
  })

  it('validates known models against blocked patterns, catalog, and live lists', () => {
    assert.equal(
      isKnownModel(
        'fireworks-ai',
        'fireworks-ai/accounts/fireworks/models/kimi-k2',
        ['fireworks-ai/accounts/fireworks/models/kimi-k2'],
      ),
      false,
    )
    assert.equal(
      isKnownModel('fireworks-ai', MODEL_CATALOG['fireworks-ai'].defaultId),
      true,
    )
    assert.equal(
      isKnownModel('synthetic', 'synthetic/hf:custom-live-model', [
        'synthetic/hf:custom-live-model',
      ]),
      true,
    )
    assert.equal(
      isKnownModel('openai', 'unlisted-model', ['gpt-6-luna']),
      false,
    )
    assert.equal(isKnownModel('openai', 'unlisted-model'), false)
  })

  it('writes valid selections, preserves existing providers, and rejects unknown models', () => {
    assert.deepEqual(readModelSelection(), {})
    assert.equal(selectedModel('openai'), MODEL_CATALOG.openai.defaultId)

    writeModelSelection('openai', 'gpt-6-sol')
    writeModelSelection('synthetic', 'synthetic/hf:live-only-model', [
      'synthetic/hf:live-only-model',
    ])

    assert.deepEqual(readModelSelection(), {
      openai: 'gpt-6-sol',
      synthetic: 'synthetic/hf:live-only-model',
    })
    assert.equal(selectedModel('openai'), 'gpt-6-sol')

    assert.throws(
      () => writeModelSelection('openai', 'missing-model'),
      /Unknown model "missing-model" for openai/,
    )
  })

  it('builds sorted picker rows from catalog, live list, and cached list', async () => {
    writeModelSelection('openai', 'gpt-6-sol')
    const defaultRows = pickerRowsFor('openai')
    assert.equal(defaultRows.length, MODEL_CATALOG.openai.models.length)
    assert.equal(defaultRows.find(r => r.id === 'gpt-6-sol')?.selected, true)
    assert.equal(
      defaultRows.find(r => r.id === MODEL_CATALOG.openai.defaultId)?.isDefault,
      true,
    )

    const mergedRows = pickerRowsFor('synthetic', {}, [
      'synthetic/hf:alpha-live',
      'synthetic/hf:moonshotai/blocked-model',
      MODEL_CATALOG.synthetic.defaultId,
    ])
    assert.equal(
      mergedRows.some(r => r.id.includes('moonshotai')),
      false,
    )
    const liveRow = mergedRows.find(r => r.id === 'synthetic/hf:alpha-live')
    assert.deepEqual(liveRow, {
      __proto__: null,
      id: 'synthetic/hf:alpha-live',
      isDefault: false,
      label: 'alpha-live',
      note: '',
      selected: false,
    })

    setMockListProviderModels(async provider =>
      provider === 'fireworks-ai'
        ? ['fireworks-ai/accounts/fireworks/models/zeta-live']
        : undefined,
    )
    const liveFireworksRows = await livePickerRowsFor('fireworks-ai')
    assert.equal(
      liveFireworksRows.some(
        r => r.id === 'fireworks-ai/accounts/fireworks/models/zeta-live',
      ),
      true,
    )
    const fallbackRows = await livePickerRowsFor('openai', {
      openai: 'gpt-6.1-terra',
    })
    assert.equal(
      fallbackRows.find(r => r.id === 'gpt-6.1-terra')?.selected,
      true,
    )

    assert.equal(
      cachedPickerRowsFor('synthetic').length,
      MODEL_CATALOG.synthetic.models.length,
    )
    writeCachedModelIds('synthetic', ['synthetic/hf:cached-only-model'])
    const cachedRows = cachedPickerRowsFor('synthetic', {
      synthetic: 'synthetic/hf:cached-only-model',
    })
    assert.equal(
      cachedRows.find(r => r.id === 'synthetic/hf:cached-only-model')?.selected,
      true,
    )
  })

  it('computes nextIdAfter with wrapping and stale selection recovery', () => {
    assert.equal(nextIdAfter('a', []), undefined)
    assert.equal(nextIdAfter('missing', ['a', 'b', 'c']), 'a')
    assert.equal(nextIdAfter('a', ['a', 'b', 'c']), 'b')
    assert.equal(nextIdAfter('c', ['a', 'b', 'c']), 'a')
  })

  it('advances model selection when possible and returns undefined for no-op lists', () => {
    assert.equal(
      advanceModelSelection({ ids: [], provider: 'openai' }),
      undefined,
    )
    assert.equal(
      advanceModelSelection({ ids: ['gpt-6-luna'], provider: 'openai' }),
      undefined,
    )
    assert.equal(
      advanceModelSelection({
        ids: ['gpt-6-luna', 'gpt-6-luna'],
        provider: 'openai',
      }),
      undefined,
    )

    const ids = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol']
    assert.equal(
      advanceModelSelection({ ids, provider: 'openai' }),
      'gpt-6.1-terra',
    )
    assert.equal(selectedModel('openai'), 'gpt-6.1-terra')

    assert.equal(
      advanceModelSelection({ ids, provider: 'openai' }),
      'gpt-6-sol',
    )
    assert.equal(
      advanceModelSelection({ ids, provider: 'openai' }),
      'gpt-6-luna',
    )

    // Stale stored selection re-enters at ids[0].
    writeModelSelection('openai', 'gpt-6-sol')
    assert.equal(
      advanceModelSelection({
        ids: ['gpt-6-luna', 'gpt-6.1-terra'],
        provider: 'openai',
      }),
      'gpt-6-luna',
    )
    assert.equal(selectedModel('openai'), 'gpt-6-luna')
  })
})
