import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { CLAUDE_NATIVE_HOOK_EVENT, CLAUDE_NATIVE_PROMPT } from './config.mts'

import type { ClaudeNativeHookConfig } from './config.mts'

export type ClaudeNativeJsonRecord = Record<string, unknown>

export interface ClaudeNativeHookIdentity {
  readonly event: string
  readonly id: string
  readonly name: string
}

export function claudeNativeHookIdentity(
  message: ClaudeNativeJsonRecord,
): ClaudeNativeHookIdentity | undefined {
  const id = message['hook_id']
  const name = message['hook_name']
  const event = message['hook_event']
  return typeof id === 'string' &&
    id &&
    typeof name === 'string' &&
    name &&
    typeof event === 'string' &&
    event
    ? { event, id, name }
    : undefined
}

export function claudeNativeHooksMatch(
  left: ClaudeNativeHookIdentity,
  right: ClaudeNativeHookIdentity,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.event === right.event
  )
}

export function claudeNativeServerState(
  value: unknown,
  config: ClaudeNativeHookConfig,
): 'connected' | 'failed' | 'pending' {
  if (!isPlainObject(value) || !Array.isArray(value['mcpServers'])) {
    return 'failed'
  }
  const servers = value['mcpServers']
  if (servers.length !== 1 || !isPlainObject(servers[0])) {
    return 'failed'
  }
  const server = servers[0]
  if (server['name'] !== config.serverName) {
    return 'failed'
  }
  if (server['status'] === 'pending') {
    return 'pending'
  }
  if (server['status'] !== 'connected' || !Array.isArray(server['tools'])) {
    return 'failed'
  }
  return server['tools'].some(
    tool => isPlainObject(tool) && tool['name'] === config.toolName,
  )
    ? 'connected'
    : 'failed'
}

export function claudeNativePromptMessage(): ClaudeNativeJsonRecord {
  return {
    message: { content: CLAUDE_NATIVE_PROMPT, role: 'user' },
    // oxlint-disable-next-line keel/prefer-undefined-over-null -- Claude stream input requires null for a root prompt.
    parent_tool_use_id: null,
    type: 'user',
  }
}

export function claudeNativeHookOutputIsAmbiguous(
  value: unknown,
  stdout: unknown,
): boolean {
  let output = value
  if (!isPlainObject(output) && typeof stdout === 'string') {
    try {
      output = JSON.parse(stdout) as unknown
    } catch {}
  }
  return (
    isPlainObject(output) &&
    [
      'additionalContext',
      'continue',
      'decision',
      'hookSpecificOutput',
      'stopReason',
      'suppressOutput',
      'systemMessage',
    ].some(key => Object.hasOwn(output, key))
  )
}

export function claudeNativeResultIsZeroApi(
  value: ClaudeNativeJsonRecord,
): boolean {
  return (
    value['subtype'] === 'success' &&
    value['duration_api_ms'] === 0 &&
    value['num_turns'] === 0 &&
    value['total_cost_usd'] === 0 &&
    // oxlint-disable-next-line keel/prefer-undefined-over-null -- Claude emits null when no model stop reason exists.
    value['stop_reason'] === null &&
    value['is_error'] === false
  )
}

export function claudeNativeHookMetadataIsExact(
  identity: ClaudeNativeHookIdentity,
): boolean {
  return (
    identity.event === CLAUDE_NATIVE_HOOK_EVENT &&
    identity.name === CLAUDE_NATIVE_HOOK_EVENT
  )
}
