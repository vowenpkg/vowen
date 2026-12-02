import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  categoryRank,
  costFor,
  formatChoice,
  imageAssessorCandidates,
  main,
  payerRank,
  pickImageAssessor,
  PRICING_SERVICE_FOR,
  pricingKeyFor,
  rankAssessors,
} from '../../../../../.vowen/scripts/ai/balancer/pick-image-assessor.mts'
import type {
  AssessorCandidate,
  AssessorChoice,
  AssessorPricing,
} from '../../../../../.vowen/scripts/ai/balancer/pick-image-assessor.mts'

const pickImageAssessorPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/pick-image-assessor.mts',
    import.meta.url,
  ),
)

test('pricingKeyFor strips routing prefix and PRICING_SERVICE_FOR maps gauge providers', () => {
  assert.equal(
    pricingKeyFor('fireworks-ai/accounts/fireworks/models/qwen3p7-plus'),
    'accounts/fireworks/models/qwen3p7-plus',
  )
  assert.equal(pricingKeyFor('gpt-6-luna'), 'gpt-6-luna')
  assert.deepEqual(PRICING_SERVICE_FOR, {
    'fireworks-ai': 'fireworks',
    synthetic: 'synthetic',
  })
})

test('costFor resolves plan, metered, aliased, and unpriced models', () => {
  const pricing: AssessorPricing = {
    services: {
      fireworks: {
        models: {
          'accounts/fireworks/models/qwen3p7-plus': { inputPerMtok: 0.45 },
          'missing-price': {},
        },
      },
      synthetic: {
        aliases: {
          'syn:small:vision': 'hf:Qwen/Qwen3.6-27B',
        },
        models: {
          'hf:Qwen/Qwen3.6-27B': { billing: 'plan' },
        },
      },
    },
  }

  assert.deepEqual(costFor({ id: 'gpt-6-luna', provider: 'openai' }, pricing), {
    kind: 'unpriced',
  })
  assert.deepEqual(
    costFor(
      {
        id: 'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
        provider: 'fireworks-ai',
      },
      { services: {} },
    ),
    { kind: 'unpriced' },
  )
  assert.deepEqual(
    costFor({ id: 'fireworks-ai/unknown', provider: 'fireworks-ai' }, pricing),
    { kind: 'unpriced' },
  )
  assert.deepEqual(
    costFor(
      { id: 'fireworks-ai/missing-price', provider: 'fireworks-ai' },
      pricing,
    ),
    { kind: 'unpriced' },
  )
  assert.deepEqual(
    costFor(
      {
        id: 'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
        provider: 'fireworks-ai',
      },
      pricing,
    ),
    { inputPerMtok: 0.45, kind: 'metered' },
  )
  assert.deepEqual(
    costFor(
      { id: 'synthetic/syn:small:vision', provider: 'synthetic' },
      pricing,
    ),
    { kind: 'plan' },
  )
})

test('categoryRank and payerRank order size categories and payers', () => {
  assert.equal(categoryRank('syn:small:vision'), 0)
  assert.equal(categoryRank('syn:vision'), 1)
  assert.equal(categoryRank('syn:large:vision'), 2)

  assert.equal(payerRank('company'), 0)
  assert.equal(payerRank('signed-in-account'), 1)
  assert.equal(payerRank('personal'), 2)
})

test('rankAssessors orders by payer, cost kind, price, size category, and id', () => {
  const candidates: AssessorCandidate[] = [
    {
      cost: { kind: 'plan' },
      id: 'synthetic/syn:large:vision',
      payer: 'personal',
      provider: 'synthetic',
    },
    {
      cost: { kind: 'plan' },
      id: 'synthetic/syn:small:vision',
      payer: 'personal',
      provider: 'synthetic',
    },
    {
      cost: { kind: 'unpriced' },
      id: 'fireworks-ai/z-unpriced',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { inputPerMtok: 0.9, kind: 'metered' },
      id: 'fireworks-ai/b-expensive',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { inputPerMtok: 0.45, kind: 'metered' },
      id: 'fireworks-ai/c-same-price',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { inputPerMtok: 0.45, kind: 'metered' },
      id: 'fireworks-ai/a-same-price',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { inputPerMtok: 0.45, kind: 'metered' },
      id: 'fireworks-ai/a-same-price',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { kind: 'plan' },
      id: 'fireworks-ai/company-plan',
      payer: 'company',
      provider: 'fireworks-ai',
    },
    {
      cost: { kind: 'plan' },
      id: 'openai/codex-vision',
      payer: 'signed-in-account',
      provider: 'openai',
    },
  ]

  const ranked = rankAssessors(candidates)
  assert.deepEqual(
    ranked.map(c => c.id),
    [
      'fireworks-ai/company-plan',
      'fireworks-ai/a-same-price',
      'fireworks-ai/a-same-price',
      'fireworks-ai/c-same-price',
      'fireworks-ai/b-expensive',
      'fireworks-ai/z-unpriced',
      'openai/codex-vision',
      'synthetic/syn:small:vision',
      'synthetic/syn:large:vision',
    ],
  )
})

test('imageAssessorCandidates, pickImageAssessor, and formatChoice cover plan, metered, and unpriced picks', () => {
  const meteredPricing: AssessorPricing = {
    services: {
      fireworks: {
        models: {
          'accounts/fireworks/models/qwen3p7-plus': { inputPerMtok: 0.45 },
        },
      },
      synthetic: {
        models: {
          'hf:Qwen/Qwen3.6-27B': { billing: 'plan' },
        },
      },
    },
  }
  const candidates = imageAssessorCandidates(meteredPricing)
  assert.ok(candidates.length >= 2)

  const meteredChoice = pickImageAssessor(meteredPricing)
  assert.equal(
    meteredChoice.pick?.id,
    'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
  )
  assert.match(
    meteredChoice.why,
    /cheapest metered vision seat at \$0\.45\/Mtok/,
  )
  const meteredText = formatChoice(meteredChoice)
  assert.match(meteredText, /Image assessor: fireworks-ai/)
  assert.match(meteredText, /\$0\.45\/Mtok in/)
  assert.match(meteredText, /plan \(no marginal cost\)/)

  const planPricing: AssessorPricing = {
    services: {
      fireworks: {
        models: {
          'accounts/fireworks/models/qwen3p7-plus': { billing: 'plan' },
        },
      },
    },
  }
  const planChoice = pickImageAssessor(planPricing)
  assert.match(planChoice.why, /its plan is already paid/)

  const unpricedChoice = pickImageAssessor({ services: {} })
  assert.match(unpricedChoice.why, /nobody has priced it/)
  assert.match(formatChoice(unpricedChoice), /UNPRICED/)

  const emptyChoice: AssessorChoice = {
    candidates: [],
    pick: undefined,
    why: 'No catalog model reads images, so an image cannot be assessed at all.',
  }
  assert.match(formatChoice(emptyChoice), /Image assessor: \(none available\)/)
})

test('main runs in-process and CLI entrypoint handles text, --json, --describe, and empty vision catalog', async t => {
  assert.equal(typeof main, 'function')

  const describeRes = spawnSync(
    process.execPath,
    [pickImageAssessorPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /picks the cheapest model/)

  const textRes = spawnSync(process.execPath, [pickImageAssessorPath], {
    encoding: 'utf8',
  })
  assert.equal(textRes.status, 0, textRes.stderr)
  assert.match(textRes.stdout, /^Image assessor: /m)

  const jsonRes = spawnSync(
    process.execPath,
    [pickImageAssessorPath, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(jsonRes.status, 0, jsonRes.stderr)
  const parsed = JSON.parse(jsonRes.stdout) as AssessorChoice
  assert.ok(parsed.pick)
  assert.ok(parsed.candidates.length > 0)

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-pick-assessor-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const modelChoicesMockPath = path.join(tmp, 'model-choices-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    modelChoicesMockPath,
    `export const MODEL_CATALOG = {
  'fireworks-ai': { defaultId: 'fw', models: [{ id: 'fw', note: 'text' }] },
  openai: { defaultId: 'oa', models: [{ id: 'oa', note: 'text' }] },
  synthetic: { defaultId: 'syn', models: [{ id: 'syn', note: 'text' }] },
}
export function modelReadsImages() {
  return false
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/pick-image-assessor.mts') &&
      specifier === '../model/choices.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(modelChoicesMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const emptyTextRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, pickImageAssessorPath],
    { encoding: 'utf8' },
  )
  assert.equal(emptyTextRes.status, 1)
  assert.match(emptyTextRes.stderr, /Image assessor: \(none available\)/)

  const emptyJsonRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, pickImageAssessorPath, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(emptyJsonRes.status, 1)
  const emptyParsed = JSON.parse(emptyJsonRes.stdout) as AssessorChoice
  assert.equal(emptyParsed.pick, undefined)
  assert.deepEqual(emptyParsed.candidates, [])
  assert.match(emptyParsed.why, /No catalog model reads images/)
})
