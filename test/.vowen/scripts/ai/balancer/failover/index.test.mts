import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  buildFailoverLadder,
  failoverProviders,
  looksLikeModelNotFound,
  primaryRequiresOpenAI,
  shouldFailover,
} from '../../../../../../.vowen/scripts/ai/balancer/failover/index.mts'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'
import {
  MODEL_EQUIVALENCE,
  MODEL_VISION_EQUIVALENCE,
} from '../../../../../../.vowen/scripts/ai/model/choices.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../../.vowen/scripts/spend/offload.mts'

const failoverPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/failover/index.mts',
    import.meta.url,
  ),
)

const ALL_UPSTREAMS = {
  [PROVIDER_ANTHROPIC]: { host: 'api.anthropic.com', port: 443 },
  [PROVIDER_FIREWORKS]: { host: 'api.fireworks.ai', port: 443 },
  [PROVIDER_ODAI]: { host: '127.0.0.1', port: 11_434 },
  [PROVIDER_OPENAI]: { host: '127.0.0.1', port: 8081 },
  [PROVIDER_OPENCODE_GO]: { host: 'opencode.ai', port: 443 },
  [PROVIDER_OPENCODE_ZEN]: { host: 'opencode.ai', port: 443 },
  [PROVIDER_SYNTHETIC]: { host: 'api.synthetic.new', port: 443 },
} as const

test('primaryRequiresOpenAI returns false only for anthropic', () => {
  assert.equal(primaryRequiresOpenAI(PROVIDER_ANTHROPIC), false)
  assert.equal(primaryRequiresOpenAI(PROVIDER_FIREWORKS), true)
  assert.equal(primaryRequiresOpenAI(PROVIDER_OPENAI), true)
  assert.equal(primaryRequiresOpenAI(PROVIDER_SYNTHETIC), true)
  assert.equal(primaryRequiresOpenAI(PROVIDER_ODAI), true)
  assert.equal(primaryRequiresOpenAI(PROVIDER_OPENCODE_ZEN), true)
  assert.equal(primaryRequiresOpenAI(PROVIDER_OPENCODE_GO), true)
})

test('shouldFailover triggers only on 402, 403, 429, and 529', () => {
  for (const status of [402, 403, 429, 529]) {
    assert.equal(
      shouldFailover(status),
      true,
      `expected failover for ${status}`,
    )
  }
  for (const status of [200, 400, 401, 404, 500, 502, 503]) {
    assert.equal(
      shouldFailover(status),
      false,
      `expected no failover for ${status}`,
    )
  }
})

test('looksLikeModelNotFound requires model mention plus a missing/inaccessible phrase', () => {
  assert.equal(looksLikeModelNotFound('not found'), false)
  assert.equal(looksLikeModelNotFound('404 path missing'), false)
  assert.equal(looksLikeModelNotFound('model overloaded'), false)

  assert.equal(
    looksLikeModelNotFound(
      '404 Model not found, inaccessible, and/or not deployed',
    ),
    true,
  )
  assert.equal(looksLikeModelNotFound('MODEL INACCESSIBLE for account'), true)
  assert.equal(looksLikeModelNotFound('Model not deployed yet'), true)
  assert.equal(
    looksLikeModelNotFound('The requested model does not exist'),
    true,
  )
})

test('failoverProviders excludes primary, places OpenCode seats before anthropic floor', () => {
  assert.deepEqual(failoverProviders(PROVIDER_FIREWORKS), [
    PROVIDER_OPENAI,
    PROVIDER_SYNTHETIC,
    PROVIDER_ODAI,
    PROVIDER_OPENCODE_ZEN,
    PROVIDER_OPENCODE_GO,
    PROVIDER_ANTHROPIC,
  ])

  assert.deepEqual(failoverProviders(PROVIDER_ANTHROPIC), [
    PROVIDER_FIREWORKS,
    PROVIDER_OPENAI,
    PROVIDER_SYNTHETIC,
    PROVIDER_ODAI,
    PROVIDER_OPENCODE_ZEN,
    PROVIDER_OPENCODE_GO,
  ])

  assert.deepEqual(failoverProviders(PROVIDER_OPENCODE_ZEN), [
    PROVIDER_FIREWORKS,
    PROVIDER_OPENAI,
    PROVIDER_SYNTHETIC,
    PROVIDER_ODAI,
    PROVIDER_OPENCODE_GO,
    PROVIDER_ANTHROPIC,
  ])
})

test('buildFailoverLadder maps families to roles, skips missing upstreams, and handles anthropic floor', () => {
  const sonnetLadder = buildFailoverLadder(
    'sonnet',
    false,
    PROVIDER_FIREWORKS,
    ALL_UPSTREAMS,
    'claude-sonnet-4-5',
    {},
  )
  assert.deepEqual(
    sonnetLadder.map(c => ({
      degradeImage: c.degradeImage,
      model: c.model,
      primary: c.primary,
      wireModel: c.wireModel,
    })),
    [
      {
        degradeImage: false,
        model: MODEL_EQUIVALENCE.code[PROVIDER_OPENAI],
        primary: PROVIDER_OPENAI,
        wireModel: MODEL_EQUIVALENCE.code[PROVIDER_OPENAI],
      },
      {
        degradeImage: false,
        model: MODEL_EQUIVALENCE.code[PROVIDER_SYNTHETIC],
        primary: PROVIDER_SYNTHETIC,
        wireModel: MODEL_EQUIVALENCE.code[PROVIDER_SYNTHETIC],
      },
      {
        degradeImage: false,
        model: 'local',
        primary: PROVIDER_ODAI,
        wireModel: 'local',
      },
      {
        degradeImage: false,
        model: 'claude-sonnet-5',
        primary: PROVIDER_OPENCODE_ZEN,
        wireModel: 'claude-sonnet-5',
      },
      {
        degradeImage: false,
        model: 'grok-4.6',
        primary: PROVIDER_OPENCODE_GO,
        wireModel: 'grok-4.6',
      },
      {
        degradeImage: false,
        model: 'claude-sonnet-4-5',
        primary: PROVIDER_ANTHROPIC,
        wireModel: 'claude-sonnet-4-5',
      },
    ],
  )

  const fableLadder = buildFailoverLadder(
    'fable',
    false,
    PROVIDER_SYNTHETIC,
    { [PROVIDER_FIREWORKS]: ALL_UPSTREAMS[PROVIDER_FIREWORKS] },
    'claude-fable-5',
  )
  assert.equal(fableLadder.length, 1)
  assert.equal(
    fableLadder[0]?.wireModel,
    MODEL_EQUIVALENCE.leading[PROVIDER_FIREWORKS],
  )

  const opusLadder = buildFailoverLadder(
    'opus',
    false,
    PROVIDER_OPENAI,
    { [PROVIDER_OPENCODE_ZEN]: ALL_UPSTREAMS[PROVIDER_OPENCODE_ZEN] },
    'claude-opus-5',
    {},
  )
  assert.equal(opusLadder.length, 1)
  assert.equal(opusLadder[0]?.wireModel, 'claude-opus-5')

  const defaultFastLadder = buildFailoverLadder(
    'haiku',
    false,
    PROVIDER_OPENAI,
    { [PROVIDER_FIREWORKS]: ALL_UPSTREAMS[PROVIDER_FIREWORKS] },
    'claude-haiku-4-5',
    {},
  )
  assert.equal(defaultFastLadder.length, 1)
  assert.equal(
    defaultFastLadder[0]?.wireModel,
    MODEL_EQUIVALENCE.fast[PROVIDER_FIREWORKS],
  )
})

test('buildFailoverLadder resolves vision equivalents, catalog vision ODAI override, and image degradation', () => {
  const imageLadder = buildFailoverLadder(
    'opus',
    true,
    PROVIDER_OPENAI,
    ALL_UPSTREAMS,
    'claude-opus-5',
    {},
  )
  assert.deepEqual(
    imageLadder.map(c => ({
      degradeImage: c.degradeImage,
      model: c.model,
      primary: c.primary,
      wireModel: c.wireModel,
    })),
    [
      {
        degradeImage: false,
        model: MODEL_EQUIVALENCE.reasoning[PROVIDER_FIREWORKS],
        primary: PROVIDER_FIREWORKS,
        wireModel: MODEL_VISION_EQUIVALENCE.reasoning[PROVIDER_FIREWORKS],
      },
      {
        degradeImage: false,
        model: MODEL_EQUIVALENCE.reasoning[PROVIDER_SYNTHETIC],
        primary: PROVIDER_SYNTHETIC,
        wireModel: MODEL_VISION_EQUIVALENCE.reasoning[PROVIDER_SYNTHETIC],
      },
      {
        degradeImage: true,
        model: 'local',
        primary: PROVIDER_ODAI,
        wireModel: 'local',
      },
      {
        degradeImage: false,
        model: 'claude-opus-5',
        primary: PROVIDER_OPENCODE_ZEN,
        wireModel: 'claude-opus-5',
      },
      {
        degradeImage: false,
        model: 'grok-4.6',
        primary: PROVIDER_OPENCODE_GO,
        wireModel: 'grok-4.6',
      },
      {
        degradeImage: false,
        model: 'claude-opus-5',
        primary: PROVIDER_ANTHROPIC,
        wireModel: 'claude-opus-5',
      },
    ],
  )

  // ODAI configured with a catalog vision model does not degrade images.
  const odaiVisionModel = 'fireworks-ai/accounts/fireworks/models/qwen3p7-plus'
  const odaiVisionLadder = buildFailoverLadder(
    'sonnet',
    true,
    PROVIDER_FIREWORKS,
    { [PROVIDER_ODAI]: ALL_UPSTREAMS[PROVIDER_ODAI] },
    'claude-sonnet-4-5',
    { ODAI_LLAMA_MODEL: odaiVisionModel },
  )
  assert.deepEqual(odaiVisionLadder, [
    {
      degradeImage: false,
      model: odaiVisionModel,
      primary: PROVIDER_ODAI,
      upstream: ALL_UPSTREAMS[PROVIDER_ODAI],
      wireModel: odaiVisionModel,
    },
  ])

  // Unknown family has no vision equivalent -> degradeImage is true on text-only seats.
  const unknownImageLadder = buildFailoverLadder(
    'unknown-family',
    true,
    PROVIDER_OPENAI,
    { [PROVIDER_FIREWORKS]: ALL_UPSTREAMS[PROVIDER_FIREWORKS] },
    'custom-model',
    {},
  )
  assert.equal(unknownImageLadder.length, 1)
  assert.equal(unknownImageLadder[0]?.degradeImage, true)
  assert.equal(
    unknownImageLadder[0]?.wireModel,
    MODEL_EQUIVALENCE.fast[PROVIDER_FIREWORKS],
  )
})

test('buildFailoverLadder skips rungs whose role model is undefined via module hooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-failover-hook-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const openCodeMockPath = path.join(tmp, 'opencode-rungs-mock.mjs')
  const modelChoicesMockPath = path.join(tmp, 'model-choices-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    openCodeMockPath,
    `export const PROVIDER_OPENCODE_ZEN = 'opencode'
export const PROVIDER_OPENCODE_GO = 'opencode-go'
export function isOpenCodeRung(provider) {
  return provider === PROVIDER_OPENCODE_ZEN || provider === PROVIDER_OPENCODE_GO
}
export function openCodeModelForRole() {
  return undefined
}
`,
  )

  writeFileSync(
    modelChoicesMockPath,
    `export const MODEL_EQUIVALENCE = {
  code: {},
  fast: {},
  leading: {},
  reasoning: {},
}
export function modelReadsImages() {
  return false
}
export function visionEquivalentModel() {
  return undefined
}
`,
  )

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/failover/index.mts')) {
      if (specifier === '../opencode-rungs.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(openCodeMockPath).href)},
        }
      }
      if (specifier === '../../model/choices.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(modelChoicesMockPath).href)},
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { buildFailoverLadder } from ${JSON.stringify(pathToFileURL(failoverPath).href)}
const ladder = buildFailoverLadder(
  'sonnet',
  false,
  'fireworks-ai',
  {
    openai: { host: '127.0.0.1', port: 8081 },
    synthetic: { host: 'api.synthetic.new', port: 443 },
    opencode: { host: 'opencode.ai', port: 443 },
    'opencode-go': { host: 'opencode.ai', port: 443 },
  },
  'claude-sonnet-4-5',
  {},
)
assert.deepEqual(ladder, [])
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
})
