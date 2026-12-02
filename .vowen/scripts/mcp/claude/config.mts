/**
 * @file Locked-down configuration for Claude native MCP hook calls.
 */

import process from 'node:process'

import { buildArgs } from '../../ai/spawn.mjs'
import { isPlainObject } from '../../objects/plain-object.mts'

import { VOWEN_ENV } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

import type { PortableMcpServer } from '../config.mts'

export const CLAUDE_NATIVE_CALLBACK_ID = 'vowen_native_hook_block'
export const CLAUDE_NATIVE_HOOK_EVENT = 'UserPromptSubmit'
export const CLAUDE_NATIVE_MAX_MESSAGE_BYTES = 1024 * 1024
export const CLAUDE_NATIVE_PROMPT = 'Run the configured native MCP hook.'

export interface ClaudeNativeHookConfig {
  readonly cwd: string
  readonly serverName: string
  readonly server: PortableMcpServer
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly timeoutMs: number
  readonly executable?: string | undefined
  readonly commandArgs?: readonly string[] | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ClaudeNativeHookResult {
  readonly outcome:
    | 'completed'
    | 'unavailable'
    | 'timed-out'
    | 'cancelled'
    | 'output-limit'
    | 'failed'
  readonly value?: string | undefined
  readonly problem?: string | undefined
  readonly receipt?: ClaudeNativeHookReceipt | undefined
}

export interface ClaudeNativeHookReceipt {
  readonly durationApiMs: 0
  readonly numTurns: 0
  readonly totalCostUsd: 0
}

function containsHookSubstitution(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.includes('${')
  }
  if (Array.isArray(value)) {
    return value.some(containsHookSubstitution)
  }
  return (
    isPlainObject(value) &&
    Object.entries(value).some(
      ([key, child]) => key.includes('${') || containsHookSubstitution(child),
    )
  )
}

export function claudeNativeHookProblem(
  config: ClaudeNativeHookConfig,
): string | undefined {
  if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 1) {
    return 'What: invalid native hook deadline. Where: invocation options. Saw: a non-positive timeout; wanted a positive integer. Fix: pass a bounded timeout.'
  }
  if (
    !config.cwd ||
    !config.serverName ||
    !config.toolName ||
    containsHookSubstitution(config.input)
  ) {
    return 'What: invalid native hook request. Where: server, tool, or input. Saw: an empty name or hook substitution; wanted fixed literal values. Fix: pass one fixed server, tool, and input object.'
  }
  return undefined
}

function claudeNativeHookSettings(config: ClaudeNativeHookConfig): string {
  return JSON.stringify({
    hooks: {
      [CLAUDE_NATIVE_HOOK_EVENT]: [
        {
          hooks: [
            {
              input: config.input,
              server: config.serverName,
              timeout: Math.max(1, Math.ceil(config.timeoutMs / 1000)),
              tool: config.toolName,
              type: 'mcp_tool',
            },
          ],
        },
      ],
    },
  })
}

function claudeNativeMcpServer(server: PortableMcpServer): unknown {
  return server.kind === 'stdio'
    ? { args: server.args, command: server.command, type: 'stdio' }
    : {
        type: 'http',
        url: server.url,
        ...(server.oauth === undefined ? {} : { oauth: server.oauth }),
        ...(server.bearerTokenEnv === undefined
          ? {}
          : {
              headers: {
                Authorization: `Bearer {env:${server.bearerTokenEnv}}`,
              },
            }),
      }
}

export function claudeNativeHookArgs(
  config: ClaudeNativeHookConfig,
): readonly string[] {
  const options = {
    allow: [],
    cwd: config.cwd,
    disallow: ['*'],
    permissionMode: 'dontAsk' as const,
    prompt: CLAUDE_NATIVE_PROMPT,
    tools: [],
  }
  return [
    ...buildArgs('claude', options),
    '--tools',
    '',
    '--allowedTools',
    '',
    '--permission-prompts',
    'none',
    '--no-session-persistence',
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--verbose',
    '--include-hook-events',
    '--restricted',
    '--strict-mcp-config',
    '--setting-sources=',
    '--settings',
    claudeNativeHookSettings(config),
    '--mcp-config',
    JSON.stringify({
      mcpServers: {
        [config.serverName]: claudeNativeMcpServer(config.server),
      },
    }),
  ]
}

export function claudeNativeHookEnv(
  config: ClaudeNativeHookConfig,
): NodeJS.ProcessEnv {
  const env = { ...(config.env ?? process.env) }
  delete env['CLAUDECODE']
  for (const knob of VOWEN_ENV) {
    env[knob.name] = knob.value
  }
  env['CLAUDE_CODE_ENTRYPOINT'] = 'vowen-native-mcp-hook'
  return env
}
