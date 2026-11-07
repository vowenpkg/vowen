import { estimateBodyTokens } from '../context-budget.mts'
import { createNoulQuestion } from '../../typed-judgment/questions.mts'
import { normalizeJudgmentToolName } from '../../typed-judgment/egress.mts'
import {
  JEV_COMPACTION_MAX_CALLS,
  JEV_COMPACTION_MAX_REQUEST_BYTES,
  JEV_COMPACTION_MAX_REQUEST_TOKENS,
  JEV_COMPACTION_MAX_STATE_BYTES,
  JEV_COMPACTION_MAX_STATE_TOKENS,
  JEV_COMPACTION_QUESTION_BATCH_SIZE,
} from './constants.mts'
import { buildJevState } from './messages.mts'
import type { IndexedToolCall, JsonRecord, ToolCall } from './types.mts'

export function jevQuestions(calls: IndexedToolCall[]): JsonRecord {
  const questions: JsonRecord = {}
  for (let index = 0, { length } = calls; index < length; index += 1) {
    const entry = calls[index]!
    const { call } = entry
    const category = normalizeJudgmentToolName(call.name)
    questions[`${call.localId}_call`] = createNoulQuestion(
      `Knowing that the ${category} category ran in the tool_calls entry whose call_ref is ${call.localId} still matters for the assistant's next action`,
      { statePaths: ['tool_calls'] },
    )
    questions[`${call.localId}_result`] = createNoulQuestion(
      `The full ${call.resultText.length}-character result in the tool_calls entry whose call_ref is ${call.localId} must remain verbatim and cannot be reproduced when needed`,
      { statePaths: ['tool_calls'] },
    )
  }
  return questions
}

function jevRequestBody(
  state: JsonRecord,
  calls: IndexedToolCall[],
): JsonRecord {
  return { questions: jevQuestions(calls), state }
}

function stateFitsJev(state: JsonRecord): boolean {
  return (
    Buffer.byteLength(JSON.stringify(state)) <=
      JEV_COMPACTION_MAX_STATE_BYTES &&
    estimateBodyTokens(state) <= JEV_COMPACTION_MAX_STATE_TOKENS
  )
}

function requestFitsJev(state: JsonRecord, calls: IndexedToolCall[]): boolean {
  const requestBody = jevRequestBody(state, calls)
  return (
    Buffer.byteLength(JSON.stringify(requestBody)) <=
      JEV_COMPACTION_MAX_REQUEST_BYTES &&
    estimateBodyTokens(requestBody) <= JEV_COMPACTION_MAX_REQUEST_TOKENS
  )
}

function indexedToolCalls(calls: ToolCall[]): IndexedToolCall[] {
  return calls.map((call, index) => ({ __proto__: null, call, index }))
}

function selectionFitsJev(messages: JsonRecord[], calls: ToolCall[]): boolean {
  const state = buildJevState(messages, calls)
  if (!stateFitsJev(state)) {
    return false
  }
  const indexed = indexedToolCalls(calls)
  for (
    let offset = 0;
    offset < indexed.length;
    offset += JEV_COMPACTION_QUESTION_BATCH_SIZE
  ) {
    if (
      !requestFitsJev(
        state,
        indexed.slice(offset, offset + JEV_COMPACTION_QUESTION_BATCH_SIZE),
      )
    ) {
      return false
    }
  }
  return true
}

export function selectOldestFittingCalls(
  messages: JsonRecord[],
  calls: ToolCall[],
): IndexedToolCall[] {
  const boundedCalls = calls.slice(0, JEV_COMPACTION_MAX_CALLS)
  let low = 0
  let high = boundedCalls.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (selectionFitsJev(messages, boundedCalls.slice(0, middle))) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return indexedToolCalls(boundedCalls.slice(0, low))
}
