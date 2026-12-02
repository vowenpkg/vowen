import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COPILOT_CHAT_PATH,
  COPILOT_MODEL_ENV,
  COPILOT_PAID_ENV,
  copilotModelForRequest,
  PROVIDER_COPILOT,
} from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'

test('copilot-rungs exports expected constants', () => {
  assert.equal(PROVIDER_COPILOT, 'github-copilot')
  assert.equal(COPILOT_CHAT_PATH, '/chat/completions')
  assert.equal(COPILOT_MODEL_ENV, 'AI_BALANCER_COPILOT_MODEL')
  assert.equal(COPILOT_PAID_ENV, 'AI_BALANCER_COPILOT_PAID')
})

test('copilotModelForRequest respects env override, strips prefixes, and maps claude models', () => {
  assert.equal(
    copilotModelForRequest('claude-sonnet-4-5', {
      [COPILOT_MODEL_ENV]: '  github-copilot/gpt-5-mini  ',
    }),
    'gpt-5-mini',
  )
  assert.equal(
    copilotModelForRequest('claude-sonnet-4-5', {
      [COPILOT_MODEL_ENV]: 'o3-mini',
    }),
    'o3-mini',
  )
  assert.equal(
    copilotModelForRequest('github-copilot/gpt-4.1', {
      [COPILOT_MODEL_ENV]: '   ',
    }),
    'gpt-4.1',
  )
  assert.equal(copilotModelForRequest('claude-opus-4-1', {}), 'gpt-4.1')
  assert.equal(copilotModelForRequest('gpt-4o', {}), 'gpt-4o')
})

test('copilotModelForRequest defaults env to process.env', t => {
  const previous = process.env[COPILOT_MODEL_ENV]
  t.after(() => {
    if (previous === undefined) {
      delete process.env[COPILOT_MODEL_ENV]
    } else {
      process.env[COPILOT_MODEL_ENV] = previous
    }
  })

  delete process.env[COPILOT_MODEL_ENV]
  assert.equal(copilotModelForRequest('claude-haiku-4-5'), 'gpt-4.1')

  process.env[COPILOT_MODEL_ENV] = 'github-copilot/gpt-4.1-mini'
  assert.equal(copilotModelForRequest('claude-haiku-4-5'), 'gpt-4.1-mini')
})
