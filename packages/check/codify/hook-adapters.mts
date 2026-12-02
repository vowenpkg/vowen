/**
 * @file Agent-agnostic PreToolUse hook protocol adapters: normalizes tool-call
 *   payloads from any AI coding agent (`.agents/hooks.json`, generic JSON, or
 *   harness-specific wire formats), formats protocol responses, and renders
 *   hook config files from one canonical spec.
 */

import type { HookViolation } from './shell-hook-rules.mts'

export type HookProtocol =
  | 'agents'
  | 'agy'
  | 'claude'
  | 'codex'
  | 'cursor'
  | 'raw'
export type HookConfigTarget = 'agents' | 'claude' | 'codex' | 'cursor'

export interface ParsedHookRequest {
  protocol: HookProtocol
  kind: 'shell' | 'write' | 'other'
  command?: string
  targetPath?: string
  content?: string
}

export interface HookResponseEvaluation {
  decision: 'allow' | 'block' | 'warn'
  violations: readonly HookViolation[]
  suggestions: readonly string[]
}

const WRITE_TOOLS = new Set([
  'apply_patch',
  'create_file',
  'edit',
  'edit_file',
  'multi_replace_file_content',
  'multiedit',
  'replace_file_content',
  'write',
  'write_file',
  'write_to_file',
])

const SHELL_TOOLS = new Set([
  'bash',
  'exec_command',
  'functions.exec_command',
  'local_shell',
  'run_command',
  'shell',
  'terminal',
  'unified_exec',
])

const CURSOR_SHELL_EVENTS = new Set(['beforeshellexecution'])
const CURSOR_WRITE_EVENTS = new Set([
  'beforefileedit',
  'beforewritefile',
  'beforetabfileedit',
])
const CODEX_TOOLS = new Set([
  'apply_patch',
  'exec_command',
  'functions.exec_command',
  'local_shell',
  'unified_exec',
])

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {}
}

function pickString(
  record: JsonRecord,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string') {
      return val
    }
  }
  return undefined
}

function extractWriteContent(record: JsonRecord): string | undefined {
  const direct = pickString(record, [
    'Content',
    'Replacement',
    'CodeContent',
    'content',
    'new_string',
    'patch',
    'input',
  ])
  if (direct !== undefined) {
    return direct
  }
  const chunks = record['ReplacementChunks']
  if (Array.isArray(chunks)) {
    const joined = chunks
      .map(c => pickString(asRecord(c), ['ReplacementContent']) ?? '')
      .filter(Boolean)
      .join('\n')
    if (joined) {
      return joined
    }
  }
  const agyEdits = record['Edits']
  if (Array.isArray(agyEdits)) {
    const joined = agyEdits
      .map(
        e =>
          pickString(asRecord(e), [
            'Replacement',
            'ReplacementContent',
            'new_string',
            'newText',
            'text',
          ]) ?? '',
      )
      .filter(Boolean)
      .join('\n')
    if (joined) {
      return joined
    }
  }
  const edits = record['edits']
  if (Array.isArray(edits)) {
    const joined = edits
      .map(
        e => pickString(asRecord(e), ['new_string', 'newText', 'text']) ?? '',
      )
      .filter(Boolean)
      .join('\n')
    if (joined) {
      return joined
    }
  }
  return undefined
}

function extractTargetPath(record: JsonRecord): string {
  return (
    pickString(record, [
      'Path',
      'TargetFile',
      'file_path',
      'filePath',
      'path',
    ]) ?? ''
  )
}

function extractCommand(
  record: JsonRecord,
  fallback?: JsonRecord,
): string | undefined {
  return (
    pickString(record, ['CommandLine', 'command', 'cmd']) ??
    (fallback
      ? pickString(fallback, ['CommandLine', 'command', 'cmd'])
      : undefined)
  )
}

function parseCamelToolCall(toolCall: JsonRecord): ParsedHookRequest {
  const toolName = (pickString(toolCall, ['name']) ?? '').toLowerCase()
  const args = asRecord(toolCall['args'])
  if (WRITE_TOOLS.has(toolName)) {
    const content = extractWriteContent(args)
    return {
      protocol: 'agy',
      kind: 'write',
      targetPath: extractTargetPath(args),
      ...(content !== undefined ? { content } : {}),
    }
  }
  const cmd = extractCommand(args)
  if (SHELL_TOOLS.has(toolName) || cmd !== undefined) {
    return { protocol: 'agy', kind: 'shell', command: cmd ?? '' }
  }
  return { protocol: 'agy', kind: 'other' }
}

function parseCursorPayload(
  payload: JsonRecord,
  eventLower: string,
): ParsedHookRequest {
  if (CURSOR_SHELL_EVENTS.has(eventLower)) {
    return {
      protocol: 'cursor',
      kind: 'shell',
      command: extractCommand(payload) ?? '',
    }
  }
  if (CURSOR_WRITE_EVENTS.has(eventLower)) {
    const content = extractWriteContent(payload)
    return {
      protocol: 'cursor',
      kind: 'write',
      targetPath: extractTargetPath(payload),
      ...(content !== undefined ? { content } : {}),
    }
  }
  const toolName = (
    pickString(payload, ['tool_name', 'tool']) ?? ''
  ).toLowerCase()
  const input = asRecord(payload['tool_input'] ?? payload['input'])
  if (WRITE_TOOLS.has(toolName)) {
    const content = extractWriteContent(input) ?? extractWriteContent(payload)
    return {
      protocol: 'cursor',
      kind: 'write',
      targetPath: extractTargetPath(input) || extractTargetPath(payload),
      ...(content !== undefined ? { content } : {}),
    }
  }
  return {
    protocol: 'cursor',
    kind: 'shell',
    command: extractCommand(input, payload) ?? '',
  }
}

function isCursorPayload(payload: JsonRecord, eventLower: string): boolean {
  return (
    CURSOR_SHELL_EVENTS.has(eventLower) ||
    CURSOR_WRITE_EVENTS.has(eventLower) ||
    pickString(payload, ['cursor_version']) !== undefined
  )
}

function resolveSnakeProtocol(
  payload: JsonRecord,
  eventRaw: string | undefined,
  toolName: string,
): HookProtocol {
  const isCodex =
    eventRaw !== undefined &&
    (CODEX_TOOLS.has(toolName) || payload['rollout_path'] !== undefined)
  return isCodex ? 'codex' : 'claude'
}

function parseSnakeOrGenericPayload(payload: JsonRecord): ParsedHookRequest {
  const eventRaw = pickString(payload, ['hook_event_name'])
  const eventLower = (eventRaw ?? '').toLowerCase()
  if (isCursorPayload(payload, eventLower)) {
    return parseCursorPayload(payload, eventLower)
  }

  const toolName = (
    pickString(payload, ['tool_name', 'tool', 'name']) ?? ''
  ).toLowerCase()
  const input = asRecord(
    payload['tool_input'] ?? payload['input'] ?? payload['args'],
  )
  const protocol = resolveSnakeProtocol(payload, eventRaw, toolName)

  if (WRITE_TOOLS.has(toolName)) {
    const content = extractWriteContent(input) ?? extractWriteContent(payload)
    return {
      protocol,
      kind: 'write',
      targetPath: extractTargetPath(input) || extractTargetPath(payload),
      ...(content !== undefined ? { content } : {}),
    }
  }
  return {
    protocol,
    kind: 'shell',
    command: extractCommand(input, payload) ?? '',
  }
}

export function parseHookPayload(rawInput: string): ParsedHookRequest {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith('{')) {
    return { protocol: 'raw', kind: 'shell', command: trimmed }
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown
    const payload = asRecord(parsed)
    if (payload['toolCall'] && typeof payload['toolCall'] === 'object') {
      return parseCamelToolCall(asRecord(payload['toolCall']))
    }
    return parseSnakeOrGenericPayload(payload)
  } catch {
    return { protocol: 'raw', kind: 'shell', command: trimmed }
  }
}

export function resolveOutputProtocol(
  formatFlag: string | undefined,
  detected: HookProtocol,
): HookProtocol {
  if (!formatFlag || formatFlag === 'auto') {
    return detected
  }
  const normalized = formatFlag.toLowerCase()
  if (normalized === 'agents' || normalized === 'agy') {
    return 'agents'
  }
  if (
    normalized === 'claude' ||
    normalized === 'codex' ||
    normalized === 'cursor' ||
    normalized === 'raw'
  ) {
    return normalized
  }
  return detected
}

export function formatBlockReason(evaluation: HookResponseEvaluation): string {
  const lines = evaluation.violations.map(
    violation =>
      `[code-is-law:${violation.rule}] ${violation.message} ${violation.guidance}`,
  )
  if (evaluation.suggestions.length > 0) {
    lines.push(`Existing scripts: ${evaluation.suggestions.join(', ')}`)
  }
  return lines.join(' ')
}

export function formatHarnessResponse(
  protocol: HookProtocol,
  evaluation: HookResponseEvaluation,
): { stdout?: string; exitCode: number } | undefined {
  const blocked = evaluation.decision === 'block'
  if (protocol === 'agents' || protocol === 'agy') {
    const payload = blocked
      ? { decision: 'deny', reason: formatBlockReason(evaluation) }
      : { decision: 'allow' }
    return { stdout: JSON.stringify(payload), exitCode: 0 }
  }
  if (protocol === 'codex') {
    if (!blocked) {
      return { exitCode: 0 }
    }
    return {
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: formatBlockReason(evaluation),
        },
      }),
      exitCode: 0,
    }
  }
  if (protocol === 'cursor') {
    const reason = blocked ? formatBlockReason(evaluation) : undefined
    const payload = blocked
      ? { permission: 'deny', user_message: reason, agent_message: reason }
      : { permission: 'allow' }
    return { stdout: JSON.stringify(payload), exitCode: 0 }
  }
  return undefined
}

export function renderAgentHooksConfig(
  target: HookConfigTarget,
  command: string,
  timeoutSeconds = 10,
): string {
  if (target === 'agents') {
    return `${JSON.stringify(
      {
        'code-is-law': {
          PreToolUse: [
            {
              matcher:
                'run_command|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content',
              hooks: [
                {
                  type: 'command',
                  command: `${command} --format agents`,
                  timeout: timeoutSeconds,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`
  }
  if (target === 'codex') {
    return `${JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: '.*',
              hooks: [
                {
                  type: 'command',
                  command: `${command} --format codex`,
                  timeout: timeoutSeconds,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`
  }
  if (target === 'cursor') {
    return `${JSON.stringify(
      {
        version: 1,
        hooks: {
          beforeShellExecution: [{ command: `${command} --format cursor` }],
          beforeFileEdit: [{ command: `${command} --format cursor` }],
        },
      },
      null,
      2,
    )}\n`
  }
  return `${JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash|Write|Edit|MultiEdit',
            hooks: [{ type: 'command', command }],
          },
        ],
      },
    },
    null,
    2,
  )}\n`
}
