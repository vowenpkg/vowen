import assert from 'node:assert/strict'
import test from 'node:test'

import { MODEL_PRICING } from '../../../../.vowen/scripts/constants/model-pricing.generated.mts'

test('MODEL_PRICING exposes frozen schema v2 pricing data for configured services', () => {
  assert.equal(Object.isFrozen(MODEL_PRICING), true)
  assert.equal(MODEL_PRICING.schemaVersion, 2)
  assert.equal(MODEL_PRICING.currency, 'USD')
  assert.equal(MODEL_PRICING.unit, 'per-Mtok')
  assert.equal(MODEL_PRICING.policy.fastMode, 'banned')
  assert.equal(MODEL_PRICING.policy.warnEveryPct, 5)
  assert.equal(MODEL_PRICING.policy.escapeScope, 'session')

  assert.deepEqual(Object.keys(MODEL_PRICING.services).toSorted(), [
    'anthropic',
    'fireworks',
    'openai',
    'synthetic',
  ])

  const anthropic = MODEL_PRICING.services['anthropic']
  assert.ok(anthropic)
  assert.equal(anthropic.defaultModel, 'claude-opus-5')
  assert.equal(anthropic.aliases?.['sonnet'], 'claude-sonnet-5')
  assert.equal(anthropic.models['claude-fable-5']?.suspended, true)
  assert.equal(anthropic.models['claude-opus-4-8']?.inputPerMtok, 5)

  const synthetic = MODEL_PRICING.services['synthetic']
  assert.ok(synthetic)
  assert.equal(synthetic.kind, 'flat-rate-openai-compatible')
  assert.equal(synthetic.plans['pack']?.pricePerMonth, 30)
})
