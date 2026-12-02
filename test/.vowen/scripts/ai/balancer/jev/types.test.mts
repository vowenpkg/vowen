import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  IndexedToolCall,
  JevCompactionOptions,
  JevCompactor,
  JevJudgmentEvaluator,
  JsonRecord,
  ToolCall,
} from '../../../../../../.vowen/scripts/ai/balancer/jev/types.mts'

test('jev type contracts accept valid structural values', async () => {
  const result: JsonRecord = {
    content: 'ok',
    tool_use_id: 't1',
    type: 'tool_result',
  }
  const call: ToolCall = {
    callIndex: 1,
    id: 't1',
    localId: 'call_0',
    name: 'read_file',
    pinned: false,
    result,
    resultIndex: 2,
    resultText: 'ok',
  }
  const indexed: IndexedToolCall = { call, index: 0 }
  const evaluate: JevJudgmentEvaluator = async () => ({
    call_0_call: { probability: 1 },
  })
  const options: JevCompactionOptions = {
    cooldownMs: 1000,
    evaluate,
    maxConcurrency: 1,
    maxCooldownEntries: 8,
    now: () => 0,
  }
  const compactor: JevCompactor = async parsed => parsed

  assert.equal(indexed.call.id, 't1')
  assert.equal(options.cooldownMs, 1000)
  assert.deepEqual(
    await evaluate({}, [indexed], new AbortController().signal),
    {
      call_0_call: { probability: 1 },
    },
  )
  assert.deepEqual(await compactor({ messages: [] }), { messages: [] })
})
