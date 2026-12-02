import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AI_BRIDGE_RELATIVE_DIR,
  CLAUDE_BRIDGE_RELATIVE_PATH,
  CODEX_BRIDGE_RELATIVE_PATH,
} from '../../../../.vowen/scripts/paths/ai-bridge.mts'

test('exports expected AI bridge relative paths', () => {
  assert.equal(AI_BRIDGE_RELATIVE_DIR, '.vowen/scripts/ai/bridge')
  assert.equal(CODEX_BRIDGE_RELATIVE_PATH, '.vowen/scripts/ai/bridge/codex.mts')
  assert.equal(
    CLAUDE_BRIDGE_RELATIVE_PATH,
    '.vowen/scripts/ai/bridge/claude.mts',
  )
})
