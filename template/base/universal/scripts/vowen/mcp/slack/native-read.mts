/**
 * @file Verify one public Slack read through existing native Claude access.
 */

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { runClaudeNativeHook } from '../claude/hook.mts'
import { MCP_PROVIDERS } from '../providers.mts'
import { codexMcpState } from '../connection/state.mts'
import { REPO_ROOT } from '../../paths.mts'
import { parseSlackArgumentsRef } from './format.mts'
import { slackChannelIdIsValid, slackCountIsValid } from './validation.mts'
import { SLACK_DEFAULT_HISTORY_LIMIT } from './tools.mts'

import type {
  ClaudeNativeHookReceipt,
  ClaudeNativeHookResult,
} from '../claude/hook.mts'
import type { PortableMcpServer } from '../config.mts'
import type { McpConnectionState } from '../connection/state.mts'
import type { McpClient } from '../providers.mts'

export type SlackHostedRouteFailure =
  | 'authentication-required'
  | 'connection-unavailable'
  | 'not-invocable-from-local-mcp'
  | 'registration-unavailable'

export function slackHostedRouteFailureIsFallbackEligible(
  failure: SlackHostedRouteFailure | undefined,
): boolean {
  return failure !== undefined
}

function codexSlackRouteFailure(
  state: McpConnectionState,
): SlackHostedRouteFailure | undefined {
  if (state === 'authentication-required') {
    return 'authentication-required'
  }
  if (
    state === 'api-key-required' ||
    state === 'approval-required' ||
    state === 'client-unavailable' ||
    state === 'failed' ||
    state === 'not-configured' ||
    state === 'registration-unavailable' ||
    state === 'timed-out'
  ) {
    return 'connection-unavailable'
  }
  return undefined
}

async function inspectCodexHostedSlackState(
  signal?: AbortSignal | undefined,
): Promise<McpConnectionState> {
  signal?.throwIfAborted()
  const executable = whichSync('codex', { nothrow: true })
  if (typeof executable !== 'string') {
    return 'client-unavailable'
  }
  try {
    const result = await spawn(executable, ['mcp', 'list', '--json'], {
      signal,
      timeout: 10_000,
      throws: false,
    })
    if (typeof result.code !== 'number' || result.code !== 0) {
      return 'failed'
    }
    return codexMcpState(result.stdout, MCP_PROVIDERS.slack.serverName)
  } catch (error) {
    signal?.throwIfAborted()
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? error.code
        : undefined
    return code === 'ETIMEDOUT' ? 'timed-out' : 'failed'
  }
}

function slackHostedNativeFailure(
  result: ClaudeNativeHookResult,
): SlackHostedRouteFailure | undefined {
  if (result.outcome === 'cancelled') {
    return undefined
  }
  if (result.outcome === 'timed-out' || result.outcome === 'unavailable') {
    return 'connection-unavailable'
  }
  if (result.outcome !== 'failed') {
    return undefined
  }
  const problem = result.problem?.toLowerCase() ?? ''
  if (
    /\b(?:authentication required|authentication-required|needs authentication|not logged in|oauth authorization required)\b/u.test(
      problem,
    )
  ) {
    return 'authentication-required'
  }
  if (
    /\b(?:connection error|connection refused|connection reset|econnrefused|econnreset|enotfound|failed to connect|transport unavailable)\b/u.test(
      problem,
    )
  ) {
    return 'connection-unavailable'
  }
  return undefined
}

function slackHostedValueRouteFailure(
  value: Record<string, unknown>,
): SlackHostedRouteFailure | undefined {
  const detail = [value['error'], value['message'], value['status']]
    .filter((item): item is string => typeof item === 'string')
    .join(' ')
    .toLowerCase()
  if (
    /\b(?:authentication required|authentication_required|not logged in|not_logged_in|unauthenticated|unauthorized)\b/u.test(
      detail,
    )
  ) {
    return 'authentication-required'
  }
  if (
    /\b(?:connection refused|connection reset|econnrefused|econnreset|enotfound|transport unavailable)\b/u.test(
      detail,
    )
  ) {
    return 'connection-unavailable'
  }
  return undefined
}

const DAY_MS = 86_400_000
const MAX_PROTOCOL_DEPTH = 2
const MAX_PROTOCOL_FIELDS = 24
const MAX_SLACK_READ_BYTES = 1024 * 1024
const SLACK_HOSTED_READ_TIMEOUT_MS = 30_000
const SLACK_PROTOCOL_KEYS = [
  'ok',
  'messages',
  'matches',
  'results',
  'total',
  'count',
  'cursor',
  'has_more',
  'data',
  'content',
] as const

export const SLACK_HOSTED_PUBLIC_SEARCH_TOOL = 'slack_search_public'
export const SLACK_HOSTED_CHANNEL_TOOL = 'slack_read_channel'
export const SLACK_HOSTED_THREAD_TOOL = 'slack_read_thread'

export interface SlackHostedToolResult {
  readonly isError?: boolean | undefined
  readonly routeFailure?: SlackHostedRouteFailure | undefined
  readonly text: string
}

interface SlackHostedInvocation {
  readonly input: Readonly<Record<string, unknown>>
  readonly toolName: string
}

export interface SlackHostedReadOptions {
  readonly now?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface SlackHostedReadShape {
  readonly kind: 'array' | 'object' | 'primitive' | 'text'
  readonly byteCount?: number | undefined
  readonly fieldCount?: number | undefined
  readonly itemCount?: number | undefined
  readonly protocolFields?: readonly SlackHostedReadProtocolField[] | undefined
}

export interface SlackHostedReadProtocolField {
  readonly path: string
  readonly type: 'array' | 'object' | 'string' | 'number' | 'boolean' | 'null'
  readonly itemCount?: number | undefined
}

export interface SlackHostedReadResult {
  readonly state: 'verified' | 'unverified' | 'failed'
  readonly reason:
    | 'tool-error'
    | 'slack-results'
    | 'text-output'
    | 'oversized-output'
    | 'unknown-shape'
    | 'native-call-failed'
  readonly server: 'feet-slack'
  readonly tool: typeof SLACK_HOSTED_PUBLIC_SEARCH_TOOL
  readonly window: { readonly after: string; readonly before: string }
  readonly nativeOutcome: ClaudeNativeHookResult['outcome']
  readonly receipt?: ClaudeNativeHookReceipt | undefined
  readonly shape?: SlackHostedReadShape | undefined
}

interface SlackHostedReadInspection {
  readonly state: SlackHostedReadResult['state']
  readonly reason: SlackHostedReadResult['reason']
  readonly shape?: SlackHostedReadShape | undefined
}

export function createSlackHostedServer(): PortableMcpServer {
  const provider = MCP_PROVIDERS.slack
  const client = provider.clients.claude
  if (client.kind !== 'oauth') {
    throw new Error(
      'What: Slack native read is unavailable. Where: provider metadata. Saw: no public OAuth registration; wanted the canonical registration. Fix: restore the Slack OAuth metadata.',
    )
  }
  return {
    kind: 'http',
    oauth: {
      ...(client.callbackPort === undefined
        ? {}
        : { callbackPort: client.callbackPort }),
      ...(client.clientId === undefined ? {} : { clientId: client.clientId }),
    },
    url: provider.url,
  }
}

export async function readSlackHostedTool(
  name: string,
  args: Record<string, unknown>,
  options?:
    | {
        readonly client?: McpClient | undefined
        readonly signal?: AbortSignal | undefined
      }
    | undefined,
): Promise<SlackHostedToolResult> {
  const opts = { __proto__: null, ...options }
  opts.signal?.throwIfAborted()
  if (opts.client === 'codex') {
    const state = await inspectCodexHostedSlackState(opts.signal)
    const routeFailure = codexSlackRouteFailure(state)
    return {
      isError: true,
      ...(routeFailure === undefined ? {} : { routeFailure }),
      text: routeFailure
        ? `What: Codex hosted Slack route is not available. Where: ${MCP_PROVIDERS.slack.serverName}. Saw: ${state}; wanted an authenticated, callable route. Fix: read through the Keel Browser Bridge.`
        : `What: the local Slack adapter cannot call a sibling Codex MCP tool. Where: ${MCP_PROVIDERS.slack.serverName}. Saw: ${state}; wanted a direct hosted Slack call from Codex. Fix: call the hosted Slack tool from Codex.`,
    }
  }
  if (opts.client !== 'claude') {
    return {
      isError: true,
      routeFailure: 'not-invocable-from-local-mcp',
      text: `What: hosted Slack route cannot be called from this local server. Where: MCP client identity. Saw: ${opts.client ?? 'unknown'}; wanted the Claude-native adapter or a callable sibling MCP tool. Fix: use the Keel Browser Bridge.`,
    }
  }
  const invocation = slackHostedInvocation(name, args)
  if ('text' in invocation) {
    return invocation
  }
  let server: PortableMcpServer
  try {
    server = createSlackHostedServer()
  } catch (error) {
    return {
      isError: true,
      routeFailure: 'registration-unavailable',
      text: `What: hosted Slack route is unavailable. Where: OAuth registration. Saw: ${String(error)}; wanted a registered Slack OAuth client. Fix: use the Keel Browser Bridge or complete hosted Slack app approval.`,
    }
  }
  const result = await runClaudeNativeHook({
    cwd: REPO_ROOT,
    input: invocation.input,
    server,
    serverName: MCP_PROVIDERS.slack.serverName,
    timeoutMs: SLACK_HOSTED_READ_TIMEOUT_MS,
    signal: opts.signal,
    toolName: invocation.toolName,
  })
  if (result.outcome !== 'completed' || result.value === undefined) {
    const routeFailure = slackHostedNativeFailure(result)
    return {
      isError: true,
      ...(routeFailure === undefined ? {} : { routeFailure }),
      text: `What: hosted Slack read failed. Where: feet-slack. Saw: ${result.outcome}${result.problem ? ` (${result.problem})` : ''}; wanted a completed native call. Fix: ${routeFailure ? 'use the Keel Browser Bridge or restore the hosted Slack connection.' : 'inspect the native MCP error, then retry the read.'}`,
    }
  }
  return slackHostedToolValue(result.value)
}

function slackHostedInvocation(
  name: string,
  args: Record<string, unknown>,
): SlackHostedInvocation | SlackHostedToolResult {
  if (name === 'read_thread') {
    return slackHostedThreadInvocation(args)
  }
  if (name === 'read_channel') {
    return slackHostedChannelInvocation(args)
  }
  return {
    isError: true,
    text: `What: hosted Slack read is unavailable. Where: ${name}. Saw: an unsupported local tool; wanted read_thread or read_channel. Fix: run pnpm run setup:credentials and select a workspace-bound Slack user token.`,
  }
}

function slackHostedThreadInvocation(
  args: Record<string, unknown>,
): SlackHostedInvocation | SlackHostedToolResult {
  const ref = parseSlackArgumentsRef(args)
  return ref
    ? {
        input: { channel_id: ref.channel, message_ts: ref.ts },
        toolName: SLACK_HOSTED_THREAD_TOOL,
      }
    : {
        isError: true,
        text: 'What: hosted Slack thread input is invalid. Where: url and ts. Saw: no channel and timestamp; wanted a permalink or channel ID with ts. Fix: pass a valid Slack reference.',
      }
}

function slackHostedChannelInvocation(
  args: Record<string, unknown>,
): SlackHostedInvocation | SlackHostedToolResult {
  const channel = args['channel']
  const limit = args['limit'] ?? SLACK_DEFAULT_HISTORY_LIMIT
  if (!slackChannelIdIsValid(channel) || !slackCountIsValid(limit, 100)) {
    return {
      isError: true,
      text: 'What: hosted Slack channel input is invalid. Where: channel and limit. Saw: an invalid channel or unverified limit; wanted a channel ID and integer from 1 to 100. Fix: reduce the limit or configure a local token.',
    }
  }
  return {
    input: { channel_id: channel, limit },
    toolName: SLACK_HOSTED_CHANNEL_TOOL,
  }
}

function slackHostedToolValue(rawValue: string): SlackHostedToolResult {
  if (Buffer.byteLength(rawValue, 'utf8') > MAX_SLACK_READ_BYTES) {
    return {
      isError: true,
      text: 'What: hosted Slack output is too large. Where: native response. Saw: more than 1MB; wanted at most 1MB. Fix: request a smaller result.',
    }
  }
  let value: unknown
  try {
    value = JSON.parse(rawValue) as unknown
  } catch {
    return {
      isError: true,
      text: 'What: hosted Slack returned malformed output. Where: native response. Saw: invalid JSON; wanted the verified messages response. Fix: run pnpm mcp slack --refresh, then retry.',
    }
  }
  if (isPlainObject(value) && hasExplicitToolError(value)) {
    const routeFailure = slackHostedValueRouteFailure(value)
    return {
      isError: true,
      ...(routeFailure === undefined ? {} : { routeFailure }),
      text: `What: hosted Slack returned a tool error. Where: native response. Saw: ${String(value['error'] ?? value['status'] ?? value['outcome'] ?? 'tool error')}; wanted a messages response. Fix: ${routeFailure ? 'use the Keel Browser Bridge or restore hosted Slack authentication.' : 'inspect the Slack tool error and correct its permission or input.'}`,
    }
  }
  if (
    !isPlainObject(value) ||
    typeof value['messages'] !== 'string' ||
    typeof value['pagination_info'] !== 'string'
  ) {
    return {
      isError: true,
      text: 'What: hosted Slack returned an error or unsupported response. Where: native response. Saw: missing message text or an error field; wanted messages and pagination_info strings. Fix: run pnpm mcp slack --refresh, then retry.',
    }
  }
  const separator = value['messages'].endsWith('\n') ? '' : '\n'
  return {
    text: `${value['messages']}${separator}${value['pagination_info']}`,
  }
}

function slackUtcDay(now: number, offset: number): string {
  return new Date(now + offset * DAY_MS).toISOString().slice(0, 10)
}

export function slackHostedReadWindow(
  options: { now?: number | undefined } = {},
): {
  readonly after: string
  readonly before: string
} {
  const opts = { __proto__: null, ...options } as typeof options
  const now = opts.now ?? Date.now()
  if (!Number.isFinite(now)) {
    throw new TypeError(
      'What: Slack read time is invalid. Where: verification clock. Saw: a non-finite value; wanted epoch milliseconds. Fix: pass a valid timestamp.',
    )
  }
  return { after: slackUtcDay(now, -1), before: slackUtcDay(now, 1) }
}

function slackReadShape(value: unknown): SlackHostedReadShape {
  if (Array.isArray(value)) {
    return { kind: 'array', itemCount: value.length }
  }
  if (isPlainObject(value)) {
    const protocolFields: SlackHostedReadProtocolField[] = []
    collectSlackProtocolFields(value, '', 0, protocolFields)
    return {
      fieldCount: Object.keys(value).length,
      kind: 'object',
      ...(protocolFields.length === 0 ? {} : { protocolFields }),
    }
  }
  return { kind: 'primitive' }
}

function slackProtocolValueType(
  value: unknown,
): SlackHostedReadProtocolField['type'] {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value)) {
    return 'array'
  }
  if (isPlainObject(value)) {
    return 'object'
  }
  if (typeof value === 'boolean') {
    return 'boolean'
  }
  if (typeof value === 'number') {
    return 'number'
  }
  return 'string'
}

function collectSlackProtocolFields(
  value: Record<string, unknown>,
  parent: string,
  depth: number,
  fields: SlackHostedReadProtocolField[],
): void {
  if (depth >= MAX_PROTOCOL_DEPTH || fields.length >= MAX_PROTOCOL_FIELDS) {
    return
  }
  for (const key of SLACK_PROTOCOL_KEYS) {
    if (!Object.hasOwn(value, key) || fields.length >= MAX_PROTOCOL_FIELDS) {
      continue
    }
    const child = value[key]
    const type = slackProtocolValueType(child)
    const path = parent ? `${parent}.${key}` : key
    fields.push({
      path,
      type,
      ...(Array.isArray(child) ? { itemCount: child.length } : {}),
    })
    if (isPlainObject(child)) {
      collectSlackProtocolFields(child, path, depth + 1, fields)
    }
  }
}

function hasExplicitToolError(value: Record<string, unknown>): boolean {
  return (
    value['isError'] === true ||
    value['ok'] === false ||
    value['success'] === false ||
    ['error', 'failed'].includes(String(value['status'] ?? '').toLowerCase()) ||
    ['error', 'failed'].includes(
      String(value['outcome'] ?? '').toLowerCase(),
    ) ||
    (Object.hasOwn(value, 'error') &&
      value['error'] !== undefined &&
      value['error'] !== null &&
      value['error'] !== false)
  )
}

export function inspectSlackHostedReadValue(
  rawValue: string,
): SlackHostedReadInspection {
  const byteCount = Buffer.byteLength(rawValue, 'utf8')
  if (byteCount > MAX_SLACK_READ_BYTES) {
    return {
      reason: 'oversized-output',
      shape: { byteCount, kind: 'text' },
      state: 'failed',
    }
  }
  let value: unknown
  try {
    value = JSON.parse(rawValue) as unknown
  } catch {
    return {
      reason: 'text-output',
      shape: { byteCount, kind: 'text' },
      state: 'unverified',
    }
  }
  const shape = slackReadShape(value)
  if (!isPlainObject(value)) {
    return { reason: 'unknown-shape', shape, state: 'unverified' }
  }
  if (hasExplicitToolError(value)) {
    return { reason: 'tool-error', shape, state: 'failed' }
  }
  if (Object.hasOwn(value, 'results') && typeof value['results'] === 'string') {
    return { reason: 'slack-results', shape, state: 'verified' }
  }
  return { reason: 'unknown-shape', shape, state: 'unverified' }
}

export async function verifySlackHostedPublicRead(
  cwd: string,
  timeoutMs: number,
  options: SlackHostedReadOptions = {},
): Promise<SlackHostedReadResult> {
  const opts = { __proto__: null, ...options } as typeof options
  const window = slackHostedReadWindow({ now: opts.now })
  const result = await runClaudeNativeHook({
    cwd,
    input: {
      content_types: 'messages',
      limit: 1,
      query: `from:me after:${window.after} before:${window.before}`,
    },
    server: createSlackHostedServer(),
    serverName: MCP_PROVIDERS.slack.serverName,
    signal: opts.signal,
    timeoutMs,
    toolName: SLACK_HOSTED_PUBLIC_SEARCH_TOOL,
  })
  const base = {
    nativeOutcome: result.outcome,
    server: MCP_PROVIDERS.slack.serverName,
    tool: SLACK_HOSTED_PUBLIC_SEARCH_TOOL,
    window,
  } as const
  if (result.outcome !== 'completed' || result.value === undefined) {
    return {
      ...base,
      reason: 'native-call-failed',
      state: 'failed',
    }
  }
  const inspection = inspectSlackHostedReadValue(result.value)
  return {
    ...base,
    ...inspection,
    ...(result.receipt === undefined ? {} : { receipt: result.receipt }),
  }
}
