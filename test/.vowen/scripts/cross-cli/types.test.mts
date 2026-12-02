import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  AdapterBypassPresentation,
  AdapterDispatchResult,
  AdapterPayload,
} from '../../../../.vowen/scripts/cross-cli/types.mts'
import * as typesModule from '../../../../.vowen/scripts/cross-cli/types.mts'

test('cross-cli types module loads and supports payload/result shapes', () => {
  assert.deepEqual(Object.keys(typesModule), [])

  const payload: AdapterPayload = {
    authorization_harness: 'codex',
    cwd: '/tmp/repo',
    hook_event_name: 'PreToolUse',
    rollout_path: '/tmp/rollout.jsonl',
    session_id: 'session-1',
    session_storage_path: '/tmp/storage.jsonl',
    tool_input: { command: 'echo hi' },
    tool_name: 'Bash',
    transcript_path: '/tmp/transcript.jsonl',
  }
  const presentation: AdapterBypassPresentation = {
    kind: 'bypass',
    phrases: ['Allow example bypass'],
  }
  const result: AdapterDispatchResult = {
    blocked: true,
    error: undefined,
    presentation,
    text: 'Blocked action',
  }

  assert.equal(payload.hook_event_name, 'PreToolUse')
  assert.equal(result.blocked, true)
  assert.equal(result.presentation?.kind, 'bypass')
})
