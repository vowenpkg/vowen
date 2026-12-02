import assert from 'node:assert/strict'
import test from 'node:test'

import {
  boundedJevName,
  buildJevState,
  collectToolCalls,
  objectValue,
} from '../../../../../../.vowen/scripts/ai/balancer/jev/messages.mts'
import { JEV_COMPACTION_TOOL_NAME_CHARS } from '../../../../../../.vowen/scripts/ai/balancer/jev/constants.mts'

test('objectValue accepts plain records and rejects primitives, null, and arrays', () => {
  assert.deepEqual(objectValue({ a: 1 }), { a: 1 })
  assert.equal(objectValue(null), undefined)
  assert.equal(objectValue(undefined), undefined)
  assert.equal(objectValue([]), undefined)
  assert.equal(objectValue('str'), undefined)
  assert.equal(objectValue(42), undefined)
})

test('boundedJevName preserves names within cap and truncates longer names with ellipsis', () => {
  const exact = 'a'.repeat(JEV_COMPACTION_TOOL_NAME_CHARS)
  assert.equal(boundedJevName(exact), exact)
  const over = 'b'.repeat(JEV_COMPACTION_TOOL_NAME_CHARS + 5)
  const bounded = boundedJevName(over)
  assert.equal(bounded.length, JEV_COMPACTION_TOOL_NAME_CHARS)
  assert.equal(bounded.endsWith('…'), true)
})

test('collectToolCalls extracts paired tool calls, handles content formats, and pins boundary messages', () => {
  const messages = [
    // 0: pinned (index 0)
    {
      content: [
        { id: 'c0', name: 'read_file', type: 'tool_use' },
        { id: 123, name: 'read_file', type: 'tool_use' },
        { id: 'unmatched', name: 'grep', type: 'tool_use' },
      ],
      role: 'assistant',
    },
    // 1: unpinned call + string content message before it
    {
      content: [
        null,
        { tool_use_id: 'c0', type: 'tool_result' },
        { tool_use_id: 99, type: 'tool_result' },
        { id: 'c1', name: 'bash', type: 'tool_use' },
      ],
      role: 'user',
    },
    // 2: unpinned result for c1 (array content) + unpinned call c2
    {
      content: [
        {
          content: [null, { text: 'line1' }, { text: 42 }, { text: 'line2' }],
          tool_use_id: 'c1',
          type: 'tool_result',
        },
        { id: 'c2', name: 'write_file', type: 'tool_use' },
      ],
      role: 'assistant',
    },
    // 3: unpinned result for c2 (string content)
    {
      content: [
        { content: 'wrote ok', tool_use_id: 'c2', type: 'tool_result' },
      ],
      role: 'user',
    },
    // 4..9: 6 preserved trailing messages (total = 10, preserve = 6 -> indices 4..9 pinned)
    { content: 'm4', role: 'assistant' },
    {
      content: [{ id: 'c3', name: 'search', type: 'tool_use' }],
      role: 'assistant',
    },
    {
      content: [{ content: 'r3', tool_use_id: 'c3', type: 'tool_result' }],
      role: 'user',
    },
    { content: 'm7', role: 'user' },
    { content: 'm8', role: 'assistant' },
    { content: 'm9', role: 'user' },
  ]

  const calls = collectToolCalls(messages)
  assert.equal(calls.length, 4)

  assert.equal(calls[0]?.id, 'c0')
  assert.equal(calls[0]?.localId, 'call_0')
  assert.equal(calls[0]?.pinned, true)
  assert.equal(calls[0]?.resultText, '')

  assert.equal(calls[1]?.id, 'c1')
  assert.equal(calls[1]?.localId, 'call_1')
  assert.equal(calls[1]?.pinned, false)
  assert.equal(calls[1]?.resultText, 'line1\nline2')

  assert.equal(calls[2]?.id, 'c2')
  assert.equal(calls[2]?.localId, 'call_2')
  assert.equal(calls[2]?.pinned, false)
  assert.equal(calls[2]?.resultText, 'wrote ok')

  assert.equal(calls[3]?.id, 'c3')
  assert.equal(calls[3]?.pinned, true)
})

test('buildJevState summarizes role counts, recent roles, and normalized tool calls', () => {
  const messages = [
    { role: 'user' },
    { role: 'assistant' },
    { role: 123 },
    { role: 'user' },
  ]
  const state = buildJevState(messages, [
    {
      callIndex: 1,
      id: 'c1',
      localId: 'call_0',
      name: 'bash_exec',
      pinned: false,
      result: {},
      resultIndex: 2,
      resultText: 'hello',
    },
  ])
  assert.equal(state['message_count'], 4)
  assert.deepEqual(
    { ...(state['roles'] as Record<string, unknown>) },
    {
      assistant: 1,
      user: 2,
    },
  )
  assert.deepEqual(state['recent_roles'], ['user', 'assistant', 123, 'user'])
  assert.deepEqual(
    (state['tool_calls'] as Array<Record<string, unknown>>).map(entry => ({
      ...entry,
    })),
    [{ call_ref: 'call_0', category: 'command', result_chars: 5 }],
  )
})
