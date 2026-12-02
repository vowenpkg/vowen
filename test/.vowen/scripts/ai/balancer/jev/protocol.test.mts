import assert from 'node:assert/strict'
import test from 'node:test'

import {
  JEV_COMPACTION_MAX_CALLS,
  JEV_COMPACTION_QUESTION_BATCH_SIZE,
} from '../../../../../../.vowen/scripts/ai/balancer/jev/constants.mts'
import {
  jevQuestions,
  selectOldestFittingCalls,
} from '../../../../../../.vowen/scripts/ai/balancer/jev/protocol.mts'
import type { ToolCall } from '../../../../../../.vowen/scripts/ai/balancer/jev/types.mts'

function makeCalls(count: number, localIdPrefix = 'call'): ToolCall[] {
  return Array.from({ length: count }, (_, index) => ({
    callIndex: index,
    id: `tool_${index}`,
    localId: `${localIdPrefix}_${index}`,
    name: index % 2 === 0 ? 'read_file' : 'bash_run',
    pinned: false,
    result: {},
    resultIndex: index,
    resultText: 'ok',
  }))
}

test('jevQuestions builds call and result noul questions per call', () => {
  const calls = makeCalls(1).map((call, index) => ({ call, index }))
  const questions = jevQuestions(calls)
  assert.ok('call_0_call' in questions)
  assert.ok('call_0_result' in questions)
  const callQuestion = questions['call_0_call'] as {
    instructions: string
    statePaths: readonly string[]
    type: string
  }
  assert.equal(callQuestion.type, 'noul')
  assert.deepEqual(callQuestion.statePaths, ['tool_calls'])
  assert.match(callQuestion.instructions, /read category/)
})

test('selectOldestFittingCalls caps at max calls and handles multiple batches', () => {
  const calls = makeCalls(JEV_COMPACTION_MAX_CALLS + 10)
  const selected = selectOldestFittingCalls([{ role: 'user' }], calls)
  assert.equal(selected.length, JEV_COMPACTION_MAX_CALLS)
  assert.ok(selected.length > JEV_COMPACTION_QUESTION_BATCH_SIZE)
  assert.equal(selected[0]?.index, 0)
  assert.equal(
    selected[selected.length - 1]?.index,
    JEV_COMPACTION_MAX_CALLS - 1,
  )
})

test('selectOldestFittingCalls returns empty when state itself exceeds state budget', () => {
  const hugeRole = 'r'.repeat(110_000)
  const messages = [{ role: hugeRole }]
  const calls = makeCalls(4)
  const selected = selectOldestFittingCalls(messages, calls)
  assert.deepEqual(selected, [])
})

test('selectOldestFittingCalls shrinks selection when request tokens exceed request budget', () => {
  // Long localIds fit inside state budget (once per call in state) but exceed
  // request budget (referenced twice per call in question instructions).
  const prefix = 'c'.repeat(3500)
  const calls = makeCalls(16, prefix)
  const selected = selectOldestFittingCalls([{ role: 'user' }], calls)
  assert.ok(selected.length > 0)
  assert.ok(selected.length < calls.length)
})
