import assert from 'node:assert/strict'
import { test } from 'node:test'

import { check } from '../../../../../../packages/ai/catalog/hooks/vowen/codify-route-nudge/index.mts'

test('codify-route-nudge emits top.action.command instead of pnpm run pnpm:...', () => {
  const result = check({ prompt: 'check all code-is-law rules' })
  assert.ok(result, 'expected a hook notification for high-confidence prompt')
  const serialized = JSON.stringify(result)
  assert.doesNotMatch(serialized, /pnpm run pnpm:/)
  assert.match(serialized, /Run: `[^`]+`/)
})
