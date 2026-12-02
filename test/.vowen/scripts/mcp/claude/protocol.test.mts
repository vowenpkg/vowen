import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { ClaudeNativeHookConfig } from '../../../../../.vowen/scripts/mcp/claude/config.mts'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/config.mts') &&
      specifier === '../../ai/spawn.mjs'
    ) {
      return nextResolve('../../ai/spawn.mts', context)
    }
    return nextResolve(specifier, context)
  },
})

const { CLAUDE_NATIVE_HOOK_EVENT, CLAUDE_NATIVE_PROMPT } =
  await import('../../../../../.vowen/scripts/mcp/claude/config.mts')
const {
  claudeNativeHookIdentity,
  claudeNativeHookMetadataIsExact,
  claudeNativeHookOutputIsAmbiguous,
  claudeNativeHooksMatch,
  claudeNativePromptMessage,
  claudeNativeResultIsZeroApi,
  claudeNativeServerState,
} = await import('../../../../../.vowen/scripts/mcp/claude/protocol.mts')

test.after(() => {
  hooks.deregister()
})

function makeConfig(): ClaudeNativeHookConfig {
  return {
    cwd: '/tmp/vowen-test',
    input: { query: 'hello' },
    server: { args: [], command: 'vowen-mcp', kind: 'stdio' },
    serverName: 'vowen',
    timeoutMs: 5000,
    toolName: 'search_docs',
  }
}

test('claudeNativeHookIdentity extracts valid identities and rejects invalid ones', () => {
  assert.deepEqual(
    claudeNativeHookIdentity({
      hook_event: CLAUDE_NATIVE_HOOK_EVENT,
      hook_id: 'hook-1',
      hook_name: CLAUDE_NATIVE_HOOK_EVENT,
    }),
    {
      event: CLAUDE_NATIVE_HOOK_EVENT,
      id: 'hook-1',
      name: CLAUDE_NATIVE_HOOK_EVENT,
    },
  )

  for (const invalid of [
    {},
    { hook_event: 'e', hook_id: '', hook_name: 'n' },
    { hook_event: 'e', hook_id: 123, hook_name: 'n' },
    { hook_event: 'e', hook_id: 'id', hook_name: '' },
    { hook_event: 'e', hook_id: 'id', hook_name: null },
    { hook_event: '', hook_id: 'id', hook_name: 'n' },
    { hook_event: 42, hook_id: 'id', hook_name: 'n' },
  ]) {
    assert.equal(claudeNativeHookIdentity(invalid), undefined)
  }
})

test('claudeNativeHooksMatch compares id, name, and event', () => {
  const base = { event: 'UserPromptSubmit', id: 'h1', name: 'UserPromptSubmit' }
  assert.equal(claudeNativeHooksMatch(base, { ...base }), true)
  assert.equal(claudeNativeHooksMatch(base, { ...base, id: 'h2' }), false)
  assert.equal(claudeNativeHooksMatch(base, { ...base, name: 'Other' }), false)
  assert.equal(claudeNativeHooksMatch(base, { ...base, event: 'Other' }), false)
})

test('claudeNativeServerState distinguishes pending, connected, and failed states', () => {
  const config = makeConfig()

  assert.equal(
    claudeNativeServerState(
      {
        mcpServers: [
          {
            name: 'vowen',
            status: 'connected',
            tools: [{ name: 'other' }, { name: 'search_docs' }],
          },
        ],
      },
      config,
    ),
    'connected',
  )

  assert.equal(
    claudeNativeServerState(
      {
        mcpServers: [{ name: 'vowen', status: 'pending' }],
      },
      config,
    ),
    'pending',
  )

  for (const failedValue of [
    null,
    [],
    {},
    { mcpServers: 'not-an-array' },
    { mcpServers: [] },
    { mcpServers: [null] },
    {
      mcpServers: [
        {
          name: 'vowen',
          status: 'connected',
          tools: [{ name: 'search_docs' }],
        },
        { name: 'extra', status: 'connected', tools: [] },
      ],
    },
    { mcpServers: [{ name: 'other', status: 'pending' }] },
    { mcpServers: [{ name: 'vowen', status: 'failed' }] },
    { mcpServers: [{ name: 'vowen', status: 'connected', tools: 'bad' }] },
    {
      mcpServers: [
        {
          name: 'vowen',
          status: 'connected',
          tools: [null, { name: 'wrong' }],
        },
      ],
    },
  ]) {
    assert.equal(claudeNativeServerState(failedValue, config), 'failed')
  }
})

test('claudeNativePromptMessage builds the root user prompt payload', () => {
  assert.deepEqual(claudeNativePromptMessage(), {
    message: { content: CLAUDE_NATIVE_PROMPT, role: 'user' },
    parent_tool_use_id: null,
    type: 'user',
  })
})

test('claudeNativeHookOutputIsAmbiguous detects control fields in object or stdout JSON', () => {
  for (const key of [
    'additionalContext',
    'continue',
    'decision',
    'hookSpecificOutput',
    'stopReason',
    'suppressOutput',
    'systemMessage',
  ]) {
    assert.equal(claudeNativeHookOutputIsAmbiguous({ [key]: true }, ''), true)
    assert.equal(
      claudeNativeHookOutputIsAmbiguous(
        undefined,
        JSON.stringify({ [key]: 1 }),
      ),
      true,
    )
  }

  assert.equal(claudeNativeHookOutputIsAmbiguous({ result: 'ok' }, ''), false)
  assert.equal(
    claudeNativeHookOutputIsAmbiguous(
      undefined,
      JSON.stringify({ result: 'ok' }),
    ),
    false,
  )
  assert.equal(claudeNativeHookOutputIsAmbiguous(undefined, '[1, 2]'), false)
  assert.equal(claudeNativeHookOutputIsAmbiguous(undefined, '{not-json'), false)
  assert.equal(claudeNativeHookOutputIsAmbiguous(undefined, 123), false)
})

test('claudeNativeResultIsZeroApi requires exact zero-API success fields', () => {
  const valid = {
    duration_api_ms: 0,
    is_error: false,
    num_turns: 0,
    stop_reason: null,
    subtype: 'success',
    total_cost_usd: 0,
  }
  assert.equal(claudeNativeResultIsZeroApi(valid), true)

  for (const overrides of [
    { subtype: 'error' },
    { duration_api_ms: 1 },
    { num_turns: 1 },
    { total_cost_usd: 0.01 },
    { stop_reason: 'end_turn' },
    { is_error: true },
  ]) {
    assert.equal(claudeNativeResultIsZeroApi({ ...valid, ...overrides }), false)
  }
})

test('claudeNativeHookMetadataIsExact requires exact hook event and name', () => {
  assert.equal(
    claudeNativeHookMetadataIsExact({
      event: CLAUDE_NATIVE_HOOK_EVENT,
      id: 'h1',
      name: CLAUDE_NATIVE_HOOK_EVENT,
    }),
    true,
  )
  assert.equal(
    claudeNativeHookMetadataIsExact({
      event: 'PreToolUse',
      id: 'h1',
      name: CLAUDE_NATIVE_HOOK_EVENT,
    }),
    false,
  )
  assert.equal(
    claudeNativeHookMetadataIsExact({
      event: CLAUDE_NATIVE_HOOK_EVENT,
      id: 'h1',
      name: 'Other',
    }),
    false,
  )
})
