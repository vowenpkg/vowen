import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isOpenCodeRung,
  OPENCODE_CHAT_PATHS,
  OPENCODE_HOST,
  OPENCODE_MESSAGES_PATHS,
  OPENCODE_PORT,
  openCodeModelForRole,
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'

test('opencode rung constants describe Zen and Go seats', () => {
  assert.equal(PROVIDER_OPENCODE_ZEN, 'opencode')
  assert.equal(PROVIDER_OPENCODE_GO, 'opencode-go')
  assert.equal(OPENCODE_HOST, 'opencode.ai')
  assert.equal(OPENCODE_PORT, 443)
  assert.deepEqual(OPENCODE_MESSAGES_PATHS, {
    opencode: '/zen/v1/messages',
    'opencode-go': '/zen/go/v1/messages',
  })
  assert.deepEqual(OPENCODE_CHAT_PATHS, {
    opencode: '/zen/v1/chat/completions',
    'opencode-go': '/zen/go/v1/chat/completions',
  })
})

test('isOpenCodeRung identifies OpenCode providers only', () => {
  assert.equal(isOpenCodeRung(PROVIDER_OPENCODE_ZEN), true)
  assert.equal(isOpenCodeRung(PROVIDER_OPENCODE_GO), true)
  assert.equal(isOpenCodeRung('anthropic'), false)
  assert.equal(isOpenCodeRung(''), false)
})

test('openCodeModelForRole maps roles for Zen, Go, and unknown providers', () => {
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_ZEN, 'code'),
    'claude-sonnet-5',
  )
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_ZEN, 'fast'),
    'claude-haiku-4-5',
  )
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_ZEN, 'leading'),
    'claude-fable-5',
  )
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_ZEN, 'reasoning'),
    'claude-opus-5',
  )
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_ZEN, 'unknown'),
    undefined,
  )

  assert.equal(openCodeModelForRole(PROVIDER_OPENCODE_GO, 'code'), 'grok-4.6')
  assert.equal(openCodeModelForRole(PROVIDER_OPENCODE_GO, 'fast'), 'gpt-6-luna')
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_GO, 'leading'),
    'grok-4.6',
  )
  assert.equal(
    openCodeModelForRole(PROVIDER_OPENCODE_GO, 'reasoning'),
    'grok-4.6',
  )
  assert.equal(openCodeModelForRole(PROVIDER_OPENCODE_GO, 'unknown'), undefined)

  assert.equal(openCodeModelForRole('anthropic', 'code'), undefined)
})
