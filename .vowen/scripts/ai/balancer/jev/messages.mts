import {
  JEV_COMPACTION_PRESERVE_MESSAGES,
  JEV_COMPACTION_TOOL_NAME_CHARS,
} from './constants.mts'
import { normalizeJudgmentToolName } from '../../typed-judgment/egress.mts'
import type { JsonRecord, ToolCall } from './types.mts'

export function objectValue(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined
}

function contentBlocks(message: JsonRecord): unknown[] {
  return Array.isArray(message['content']) ? message['content'] : []
}

function blockText(block: JsonRecord): string {
  const content = block['content']
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .map(item => objectValue(item)?.['text'])
    .filter((text): text is string => typeof text === 'string')
    .join('\n')
}

export function boundedJevName(value: string): string {
  return value.length <= JEV_COMPACTION_TOOL_NAME_CHARS
    ? value
    : `${value.slice(0, JEV_COMPACTION_TOOL_NAME_CHARS - 1)}…`
}

function isPinned(index: number, total: number): boolean {
  return index === 0 || index >= total - JEV_COMPACTION_PRESERVE_MESSAGES
}

export function collectToolCalls(messages: JsonRecord[]): ToolCall[] {
  const results = new Map<
    string,
    { block: JsonRecord; messageIndex: number; text: string }
  >()
  for (
    let messageIndex = 0, { length } = messages;
    messageIndex < length;
    messageIndex += 1
  ) {
    const message = messages[messageIndex]!
    for (const item of contentBlocks(message)) {
      const block = objectValue(item)
      if (block?.['type'] !== 'tool_result') {
        continue
      }
      const id = block['tool_use_id']
      if (typeof id === 'string') {
        results.set(id, { block, messageIndex, text: blockText(block) })
      }
    }
  }
  const calls: ToolCall[] = []
  for (
    let callIndex = 0, { length } = messages;
    callIndex < length;
    callIndex += 1
  ) {
    const message = messages[callIndex]!
    for (const item of contentBlocks(message)) {
      const block = objectValue(item)
      if (block?.['type'] !== 'tool_use') {
        continue
      }
      const id = block['id']
      const name = block['name']
      if (typeof id !== 'string' || typeof name !== 'string') {
        continue
      }
      const result = results.get(id)
      if (result === undefined) {
        continue
      }
      calls.push({
        callIndex,
        id,
        localId: `call_${calls.length}`,
        name,
        pinned:
          isPinned(callIndex, messages.length) ||
          isPinned(result.messageIndex, messages.length),
        result: result.block,
        resultIndex: result.messageIndex,
        resultText: result.text,
      })
    }
  }
  return calls
}

export function buildJevState(
  messages: JsonRecord[],
  calls: ToolCall[],
): JsonRecord {
  const roles: JsonRecord = Object.create(null)
  for (let index = 0, { length } = messages; index < length; index += 1) {
    const role = messages[index]!['role']
    if (typeof role === 'string') {
      roles[role] = Number(roles[role] ?? 0) + 1
    }
  }
  return {
    context:
      'A coding assistant conversation is being compacted. Only structural metadata is available. Decide which completed tool calls and full results remain necessary.',
    message_count: messages.length,
    recent_roles: messages
      .slice(-JEV_COMPACTION_PRESERVE_MESSAGES)
      .map(message => message['role']),
    roles,
    tool_calls: calls.map(call => ({
      __proto__: null,
      call_ref: call.localId,
      category: normalizeJudgmentToolName(call.name),
      result_chars: call.resultText.length,
    })),
  }
}
