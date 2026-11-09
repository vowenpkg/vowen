import assert from 'node:assert/strict'
import test from 'node:test'

import { isAgentEnvironment } from '../../template/base/universal/.config/vowen/lib/agent-env.mts'
import { errorMessage } from '../../template/base/universal/scripts/vowen/errors/message.mts'
import { envAsBoolean } from '../../template/base/universal/scripts/vowen/paths/runtime.mts'
import {
  isAlreadySorted,
  stringComparator,
} from '../../template/base/universal/.config/vowen/oxlint-plugin/lib/comparators.mts'

test('agent environment detection uses the Vowen-supported environment signals', () => {
  assert.equal(isAgentEnvironment({}), false)
  assert.equal(isAgentEnvironment({ CLAUDECODE: '1' }), true)
  assert.equal(isAgentEnvironment({ CURSOR_AGENT: '1' }), true)
  assert.equal(isAgentEnvironment({ CODEX_CLI: '1' }), true)
  assert.equal(isAgentEnvironment({ GITHUB_COPILOT: '1' }), true)
})

test('natural string ordering remains case-insensitive and numeric-aware', () => {
  assert.ok(stringComparator('item2', 'item10') < 0)
  assert.ok(stringComparator('apple', 'Mango') < 0)
  assert.equal(isAlreadySorted(['item1', 'item2', 'item10']), true)
  assert.equal(isAlreadySorted(['item1', 'item10', 'item2']), false)
})

test('environment boolean parsing treats unset, zero, and false values as false', () => {
  assert.equal(envAsBoolean(undefined), false)
  assert.equal(envAsBoolean('0'), false)
  assert.equal(envAsBoolean('false'), false)
  assert.equal(envAsBoolean('yes'), true)
  assert.equal(envAsBoolean('TRUE'), true)
})

test('error messages retain causes and normalize unknown values', () => {
  const error = new Error('outer', { cause: new Error('inner') })
  assert.equal(errorMessage(error), 'outer: inner')
  assert.equal(errorMessage(undefined), 'Unknown error')
  assert.equal(errorMessage({}), 'Unknown error')
  assert.equal(errorMessage('failure'), 'failure')
})
