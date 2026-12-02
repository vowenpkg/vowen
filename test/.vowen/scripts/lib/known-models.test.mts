import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { AI_TIER } from '../../../../.vowen/scripts/ai/tier.mts'

const SET_REPO_ROOT_KEY = Symbol.for('vowen.test.knownModels.setRepoRoot')
const realPathsUrl = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href

const pathsStubSource = `
import { REPO_ROOT as realRepoRoot } from ${JSON.stringify(realPathsUrl)}
export let REPO_ROOT = realRepoRoot
globalThis[Symbol.for('vowen.test.knownModels.setRepoRoot')] = next => {
  REPO_ROOT = next ?? realRepoRoot
}
`
const pathsStubUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(pathsStubSource)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/lib/known-models.mts') &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: pathsStubUrl }
    }
    return nextResolve(specifier, context)
  },
})

const {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  KNOWN_MODELS,
  LADDER_ROW_BY_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODEL,
  SUB_FLOOR_MODELS,
  TIER_ALIASES,
  TIER_MODELS,
  isAdaptiveOnlyModel,
  ladderRowForModel,
  loadKnownModels,
} = await import('../../../../.vowen/scripts/lib/known-models.mts')

hook.deregister()

function setRepoRoot(dir: string | undefined): void {
  const setter = (
    globalThis as Record<
      symbol,
      ((next: string | undefined) => void) | undefined
    >
  )[SET_REPO_ROOT_KEY]
  assert.ok(setter, 'paths stub setter should be registered')
  setter(dir)
}

function makeTempPricingRepo(t: test.TestContext, content?: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-known-models-'))
  t.after(() => {
    setRepoRoot(undefined)
    rmSync(dir, { recursive: true, force: true })
  })
  if (content !== undefined) {
    const pricingDir = path.join(dir, '.vowen/scripts/constants')
    mkdirSync(pricingDir, { recursive: true })
    writeFileSync(path.join(pricingDir, 'model-pricing.json'), content, 'utf8')
  }
  setRepoRoot(dir)
  return dir
}

test('floor constants, sub-floor constants, tier sets, and ladder reverse index match AI_TIER', () => {
  assert.equal(FLOOR_MODEL, AI_TIER.haiku.model)
  assert.equal(FLOOR_EFFORT, AI_TIER.haiku.effort)
  assert.equal(SUB_FLOOR_MODEL, AI_TIER.nano.model)
  assert.equal(SUB_FLOOR_EFFORT, AI_TIER.nano.effort)
  assert.equal(
    SUB_FLOOR_MODELS.fireworks,
    'accounts/fireworks/models/deepseek-v4-flash',
  )
  assert.equal(SUB_FLOOR_MODELS.openai, 'gpt-6-luna')
  assert.equal(SUB_FLOOR_MODELS.synthetic, 'hf:zai-org/GLM-4.7-Flash')
  for (const model of Object.values(SUB_FLOOR_MODELS)) {
    assert.equal(KNOWN_MODELS.has(model), true)
  }

  assert.deepEqual(
    new Set(TIER_ALIASES),
    new Set(['fable', 'haiku', 'nano', 'opus', 'sonnet']),
  )
  assert.deepEqual(
    new Set(TIER_MODELS),
    new Set(Object.values(AI_TIER).map(row => row.model)),
  )

  for (const [tier, row] of Object.entries(AI_TIER)) {
    const mapped = LADDER_ROW_BY_MODEL.get(row.model)
    assert.deepEqual(mapped, {
      effort: row.effort,
      model: row.model,
      tier,
    })
    assert.deepEqual(ladderRowForModel(row.model), mapped)
  }

  assert.equal(ladderRowForModel('gpt-5-codex'), undefined)
})

test('isAdaptiveOnlyModel identifies adaptive-only models', () => {
  assert.equal(isAdaptiveOnlyModel('claude-fable-5'), true)
  assert.equal(isAdaptiveOnlyModel('claude-mythos-5'), true)
  assert.equal(isAdaptiveOnlyModel('claude-sonnet-4-6'), false)
})

test('KNOWN_MODELS includes tier models and priced registry models, excluding bare aliases', () => {
  for (const model of TIER_MODELS) {
    assert.equal(KNOWN_MODELS.has(model), true)
  }
  assert.equal(KNOWN_MODELS.has('claude-opus-5'), true)
  assert.equal(KNOWN_MODELS.has('<synthetic>'), true)
  for (const alias of TIER_ALIASES) {
    assert.equal(KNOWN_MODELS.has(alias), false)
  }
})

test('loadKnownModels falls back to TIER_MODELS when pricing file is missing', t => {
  makeTempPricingRepo(t)
  const loaded = loadKnownModels()
  assert.deepEqual(new Set(loaded), new Set(TIER_MODELS))
})

test('loadKnownModels falls back to TIER_MODELS when pricing file is invalid JSON', t => {
  makeTempPricingRepo(t, '{not valid json')
  const loaded = loadKnownModels()
  assert.deepEqual(new Set(loaded), new Set(TIER_MODELS))
})

test('loadKnownModels handles missing services and models fields and adds priced models', t => {
  makeTempPricingRepo(t, JSON.stringify({}))
  assert.deepEqual(new Set(loadKnownModels()), new Set(TIER_MODELS))

  makeTempPricingRepo(
    t,
    JSON.stringify({
      services: {
        emptyService: {},
        customService: {
          models: {
            'custom-model-a': { inputPerMtok: 1 },
            'custom-model-b': { inputPerMtok: 2 },
          },
        },
      },
    }),
  )
  const loaded = loadKnownModels()
  for (const model of TIER_MODELS) {
    assert.equal(loaded.has(model), true)
  }
  assert.equal(loaded.has('custom-model-a'), true)
  assert.equal(loaded.has('custom-model-b'), true)
})
