import assert from 'node:assert/strict'
import test from 'node:test'

import { applyJevAnswers } from '../../../../../../.vowen/scripts/ai/balancer/jev/decisions.mts'
import { JEV_COMPACTION_RESULT_HEAD_CHARS } from '../../../../../../.vowen/scripts/ai/balancer/jev/constants.mts'
import type {
  IndexedToolCall,
  JsonRecord,
} from '../../../../../../.vowen/scripts/ai/balancer/jev/types.mts'

function makeIndexedCall(
  index: number,
  options: {
    readonly id?: string
    readonly pinned?: boolean
    readonly resultText?: string
  } = {},
): IndexedToolCall {
  return {
    call: {
      callIndex: index,
      id: options.id ?? `id_${index}`,
      localId: `call_${index}`,
      name: 'read_file',
      pinned: options.pinned ?? false,
      result: {},
      resultIndex: index,
      resultText: options.resultText ?? 'short',
    },
    index,
  }
}

test('applyJevAnswers throws when evaluator answers lack finite probabilities in [0, 1]', () => {
  const calls = [makeIndexedCall(0)]
  for (const answers of [
    {},
    { call_0_result: { probability: 'bad' } },
    { call_0_result: { probability: Number.NaN } },
    { call_0_result: { probability: -0.1 } },
    { call_0_result: { probability: 1.1 } },
    { call_0_result: { noul: 0.1 }, call_0_call: {} },
  ]) {
    assert.throws(
      () => applyJevAnswers({ messages: [] }, [], calls, answers),
      /Jev response has no finite/,
    )
  }
})

test('applyJevAnswers returns original parsed object when all calls are pinned or retained', () => {
  const parsed: JsonRecord = { messages: [{ content: 'x', role: 'user' }] }
  const calls = [
    makeIndexedCall(0, { pinned: true }),
    makeIndexedCall(1, { pinned: false }),
  ]
  const out = applyJevAnswers(parsed, [], calls, {
    call_1_result: { probability: 0.5 },
  })
  assert.equal(out, parsed)
})

test('applyJevAnswers drops calls, truncates long results, keeps short results, and preserves non-target blocks', () => {
  const longText = 'x'.repeat(JEV_COMPACTION_RESULT_HEAD_CHARS + 121)
  const shortText = 'y'.repeat(JEV_COMPACTION_RESULT_HEAD_CHARS + 120)
  const calls = [
    makeIndexedCall(0, { id: 'drop_call_id' }),
    makeIndexedCall(1, { id: 'truncate_id', resultText: longText }),
    makeIndexedCall(2, { id: 'keep_short_id', resultText: shortText }),
  ]
  const messages: JsonRecord[] = [
    { content: 'plain-string-content', role: 'user' },
    {
      content: [{ id: 'drop_call_id', name: 'read', type: 'tool_use' }],
      role: 'assistant',
    },
    {
      content: [
        'raw-item',
        { text: 'keep-text', type: 'text' },
        { tool_use_id: 'drop_call_id', type: 'tool_result' },
        { id: 'truncate_id', name: 'read', type: 'tool_use' },
        { content: longText, tool_use_id: 'truncate_id', type: 'tool_result' },
        {
          content: shortText,
          tool_use_id: 'keep_short_id',
          type: 'tool_result',
        },
        { id: 'other_id', name: 'read', type: 'tool_use' },
      ],
      role: 'user',
    },
  ]
  const parsed: JsonRecord = { messages, model: 'claude-3' }
  const out = applyJevAnswers(parsed, messages, calls, {
    call_0_call: { noul: 0.2 },
    call_0_result: { noul: 0.1 },
    call_1_call: { probability: 0.8 },
    call_1_result: { probability: 0.2 },
    call_2_call: { noul: 0.9 },
    call_2_result: { noul: 0.3 },
  })

  assert.equal(out['model'], 'claude-3')
  const nextMessages = out['messages'] as JsonRecord[]
  assert.equal(nextMessages.length, 2)
  assert.deepEqual(nextMessages[0], {
    content: 'plain-string-content',
    role: 'user',
  })
  const blocks = nextMessages[1]?.['content'] as unknown[]
  assert.equal(blocks.length, 6)
  assert.equal(blocks[0], 'raw-item')
  assert.deepEqual(blocks[1], { text: 'keep-text', type: 'text' })
  assert.deepEqual(blocks[2], {
    id: 'truncate_id',
    name: 'read',
    type: 'tool_use',
  })
  assert.deepEqual(blocks[3], {
    content:
      `${'x'.repeat(JEV_COMPACTION_RESULT_HEAD_CHARS)}\n` +
      '[Jev compacted 121 characters; rerun the tool if needed]',
    tool_use_id: 'truncate_id',
    type: 'tool_result',
  })
  assert.deepEqual(blocks[4], {
    content: shortText,
    tool_use_id: 'keep_short_id',
    type: 'tool_result',
  })
  assert.deepEqual(blocks[5], {
    id: 'other_id',
    name: 'read',
    type: 'tool_use',
  })
})
