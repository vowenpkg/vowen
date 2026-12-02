import {
  JEV_COMPACTION_RESULT_HEAD_CHARS,
  JEV_COMPACTION_RETAIN_PROBABILITY,
} from './constants.mts'
import { objectValue } from './messages.mts'
import type { IndexedToolCall, JsonRecord } from './types.mts'

function answerProbability(answers: JsonRecord, name: string): number {
  const answer = objectValue(answers[name])
  const value = answer?.['probability'] ?? answer?.['noul']
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new Error(`Jev response has no finite ${name} probability`)
  }
  return value
}

function truncateToolResult(block: JsonRecord, text: string): JsonRecord {
  if (text.length <= JEV_COMPACTION_RESULT_HEAD_CHARS + 120) {
    return block
  }
  return {
    ...block,
    content:
      `${text.slice(0, JEV_COMPACTION_RESULT_HEAD_CHARS)}\n` +
      `[Jev compacted ${text.length - JEV_COMPACTION_RESULT_HEAD_CHARS} characters; rerun the tool if needed]`,
  }
}

export function applyJevAnswers(
  parsed: JsonRecord,
  messages: JsonRecord[],
  calls: IndexedToolCall[],
  answers: JsonRecord,
): JsonRecord {
  const actions = new Map<string, 'drop-call' | 'drop-result'>()
  for (let index = 0, { length } = calls; index < length; index += 1) {
    const entry = calls[index]!
    const { call } = entry
    if (call.pinned) {
      continue
    }
    if (
      answerProbability(answers, `${call.localId}_result`) >=
      JEV_COMPACTION_RETAIN_PROBABILITY
    ) {
      continue
    }
    actions.set(
      call.id,
      answerProbability(answers, `${call.localId}_call`) >=
        JEV_COMPACTION_RETAIN_PROBABILITY
        ? 'drop-result'
        : 'drop-call',
    )
  }
  if (actions.size === 0) {
    return parsed
  }
  const nextMessages = messages.flatMap(message => {
    const content = message['content']
    if (!Array.isArray(content)) {
      return [message]
    }
    const next = content.flatMap(item => {
      const block = objectValue(item)
      if (block === undefined) {
        return [item]
      }
      const id =
        block['type'] === 'tool_use'
          ? block['id']
          : block['type'] === 'tool_result'
            ? block['tool_use_id']
            : undefined
      const action = typeof id === 'string' ? actions.get(id) : undefined
      if (action === 'drop-call') {
        return []
      }
      if (action === 'drop-result' && block['type'] === 'tool_result') {
        const entry = calls.find(candidate => candidate.call.id === id)!
        return [truncateToolResult(block, entry.call.resultText)]
      }
      return [item]
    })
    return next.length === 0 ? [] : [{ ...message, content: next }]
  })
  return { ...parsed, messages: nextMessages }
}
