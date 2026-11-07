#!/usr/bin/env node
/**
 * @file Slack MCP server — reads threads and posts as the operator over stdio.
 *   Prefers an existing local token. Hosted browser authentication supplies
 *   supported reads only when no local token exists.
 */

import { getScriptArgs } from '../../process/script-output.mts'
import crypto from 'node:crypto'
import process from 'node:process'

import { PromiseQueue } from '@fleet/lib-stable/promises/queue'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import { getScriptLogger } from '../../process/script-output.mts'

import {
  postMessage,
  readChannel,
  readThread,
  resolveUserNames,
  searchMessages,
} from './client.mts'
import { missingTokenMessage, readSlackUserToken } from './credential.mts'
import { slackFailureMessage } from './errors.mts'
import { readSlackHostedTool } from './native-read.mts'
import { slackHostedRouteFailureIsFallbackEligible } from './native-read.mts'
import {
  readSlackBrowser,
  SlackSignInRequiredError,
} from './browser-adapter.mts'
import { resolveMcpClientIdentity } from '../client.mts'
import { getMcpClientInfo } from '../protocol.mts'
import { slackToolArgumentsProblem } from './validation.mts'
import {
  collectUserIds,
  parseSlackArgumentsRef,
  renderMrkdwn,
  renderThread,
} from './format.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { createMcpRequestHandler } from '../protocol.mts'
import { serveMcpStdio, writeMcpStdioResponse } from '../stdio.mts'
import {
  SLACK_DEFAULT_HISTORY_LIMIT,
  SLACK_DEFAULT_SEARCH_COUNT,
  SLACK_TOOLS,
} from './tools.mts'

import type { SlackMessage } from './client.mts'
import type { RenderedMessage } from './format.mts'
import type { McpRequestContext, McpToolResult } from '../protocol.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Matches the server's key in `.mcp.json`: a client reaches `read_thread`
 * as `mcp__keel-slack__read_thread`.
 */
const SERVER_NAME = 'slack'
const SERVER_VERSION = '1.0.0'

export const SLACK_MAX_PENDING_REQUESTS = 32
export const SLACK_MAX_CONFIRMATIONS = 128
export const SLACK_CONFIRMATION_TTL_MS = 5 * 60 * 1000
const slackToolQueue = new PromiseQueue(1, SLACK_MAX_PENDING_REQUESTS)
const slackConfirmations = new Map<
  string,
  { readonly expiresAt: number; readonly payload: string }
>()

function textResult(text: string, isError = false): McpToolResult {
  return { content: [{ text, type: 'text' }], isError }
}

function slackConfirmationPayload(
  channel: string,
  text: string,
  options?: { readonly threadTs?: string | undefined } | undefined,
): string {
  const { threadTs } = {
    __proto__: null,
    ...options,
  } as { threadTs?: string | undefined }
  // oxlint-disable-next-line keel/prefer-undefined-over-null -- null distinguishes a root message in the confirmation tuple.
  return JSON.stringify([channel, threadTs ?? null, text])
}

function pruneSlackConfirmations(now: number): void {
  for (const [token, confirmation] of slackConfirmations) {
    if (confirmation.expiresAt <= now) {
      slackConfirmations.delete(token)
    }
  }
}

function issueSlackConfirmation(payload: string): string {
  const now = Date.now()
  pruneSlackConfirmations(now)
  while (slackConfirmations.size >= SLACK_MAX_CONFIRMATIONS) {
    const oldest = slackConfirmations.keys().next().value as string | undefined
    if (oldest === undefined) {
      break
    }
    slackConfirmations.delete(oldest)
  }
  let token: string
  do {
    token = `send-${crypto.randomBytes(32).toString('hex')}`
  } while (slackConfirmations.has(token))
  slackConfirmations.set(token, {
    expiresAt: now + SLACK_CONFIRMATION_TTL_MS,
    payload,
  })
  return token
}

function consumeSlackConfirmation(token: string, payload: string): boolean {
  const confirmation = slackConfirmations.get(token)
  if (!confirmation) {
    return false
  }
  slackConfirmations.delete(token)
  return confirmation.expiresAt > Date.now() && confirmation.payload === payload
}

export function previewText(
  channel: string,
  text: string,
  token: string,
  options?: { readonly threadTs?: string | undefined } | undefined,
): string {
  const { threadTs } = {
    __proto__: null,
    ...options,
  } as { threadTs?: string | undefined }
  return (
    `NOT SENT — preview only.\n` +
    `  Channel: ${channel}${threadTs ? `\n  Thread:  ${threadTs}` : ''}\n` +
    `  Text:\n${text}\n\n` +
    `Send it by calling again with confirm_token: ${token}\n`
  )
}

async function renderMessages(
  token: string,
  messages: readonly SlackMessage[],
  context?: McpRequestContext | undefined,
): Promise<RenderedMessage[]> {
  const names = await resolveUserNames(token, collectUserIds(messages), {
    signal: context?.signal,
  })
  const out: RenderedMessage[] = []
  for (let i = 0, { length } = messages; i < length; i += 1) {
    const message = messages[i]!
    out.push({
      author: names.get(message.user ?? '') ?? message.user ?? 'unknown',
      text: renderMrkdwn(message.text ?? '', { names }),
      ts: message.ts ?? '',
    })
  }
  return out
}

const REF_HELP =
  'Could not read a channel and timestamp from `url`. Pass a Slack permalink, or a channel id together with `ts`.'

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  options?: McpRequestContext | undefined,
): Promise<McpToolResult> {
  const { signal } = { __proto__: null, ...options } as McpRequestContext
  signal?.throwIfAborted()
  const problem = slackToolArgumentsProblem(name, args)
  if (problem) {
    return textResult(problem, true)
  }
  const token = await readSlackUserToken()
  signal?.throwIfAborted()
  if (!token) {
    if (name === 'read_channel' || name === 'read_thread') {
      const client = resolveMcpClientIdentity(
        process.env,
        getMcpClientInfo(options),
      )
      const result = await readSlackHostedTool(name, args, {
        client,
        signal,
      })
      if (slackHostedRouteFailureIsFallbackEligible(result.routeFailure)) {
        try {
          const text = await readSlackBrowser(name, args, { signal })
          return textResult(text)
        } catch (error) {
          signal?.throwIfAborted()
          if (error instanceof SlackSignInRequiredError) {
            return textResult(
              'Sign in to Slack in the open browser window, then retry.',
              true,
            )
          }
          logger.error(
            `mcp/slack: browser read failed (${errorMessage(error)})`,
          )
          return textResult(
            `Slack could not be read in the open browser window (${errorMessage(error)}).`,
            true,
          )
        }
      }
      return textResult(result.text, result.isError ?? false)
    }
    return textResult(missingTokenMessage(), true)
  }
  if (name === 'post_message' || name === 'reply_to_thread') {
    return await handleWrite(name, args, token, options)
  }
  return await handleRead(name, args, token, options)
}

async function handleRead(
  name: string,
  args: Record<string, unknown>,
  token: string,
  context?: McpRequestContext | undefined,
): Promise<McpToolResult> {
  if (name === 'read_thread') {
    const ref = parseSlackArgumentsRef(args)
    if (!ref) {
      return textResult(REF_HELP, true)
    }
    const messages = await readThread(token, ref.channel, ref.ts, {
      signal: context?.signal,
    })
    return textResult(
      renderThread(await renderMessages(token, messages, context)),
    )
  }
  if (name === 'read_channel') {
    const channel = String(args['channel'] ?? '')
    const limit = Number(args['limit'] ?? SLACK_DEFAULT_HISTORY_LIMIT)
    const messages = await readChannel(token, channel, limit, {
      signal: context?.signal,
    })
    return textResult(
      renderThread(await renderMessages(token, messages, context)),
    )
  }
  if (name === 'search_messages') {
    const query = String(args['query'] ?? '')
    const count = Number(args['count'] ?? SLACK_DEFAULT_SEARCH_COUNT)
    const envelope = await searchMessages(token, query, count, {
      signal: context?.signal,
    })
    return textResult(JSON.stringify(envelope, undefined, 2))
  }
  if (name === 'resolve_users') {
    const ids = Array.isArray(args['ids'])
      ? (args['ids'] as unknown[]).map(String)
      : []
    const names = await resolveUserNames(token, ids, {
      signal: context?.signal,
    })
    return textResult(JSON.stringify(Object.fromEntries(names), undefined, 2))
  }
  return textResult(`unknown tool: ${name}`, true)
}

async function handleWrite(
  name: string,
  args: Record<string, unknown>,
  token: string,
  context?: McpRequestContext | undefined,
): Promise<McpToolResult> {
  const text = String(args['text'] ?? '')
  let channel: string
  let threadTs: string | undefined
  if (name === 'reply_to_thread') {
    const ref = parseSlackArgumentsRef(args)
    if (!ref) {
      return textResult(REF_HELP, true)
    }
    channel = ref.channel
    threadTs = ref.ts
  } else {
    channel = String(args['channel'] ?? '')
  }
  if (!channel || !text) {
    return textResult('Both a channel and message text are required.', true)
  }
  const payload = slackConfirmationPayload(channel, text, { threadTs })
  const supplied = args['confirm_token']
  if (supplied === undefined || supplied === '') {
    const confirmation = issueSlackConfirmation(payload)
    return textResult(previewText(channel, text, confirmation, { threadTs }))
  }
  if (!consumeSlackConfirmation(String(supplied), payload)) {
    return textResult(
      'confirm_token is invalid, expired, already used, or belongs to another payload. Fix: request a fresh preview.',
      true,
    )
  }
  await postMessage(token, channel, text, { threadTs, signal: context?.signal })
  return textResult(
    `Sent to ${channel}${threadTs ? ` (thread ${threadTs})` : ''}.`,
  )
}

function formatSlackToolError(error: unknown): McpToolResult {
  return textResult(slackFailureMessage(error), true)
}

async function queueSlackToolCall(
  name: string,
  args: Record<string, unknown>,
  context?: McpRequestContext | undefined,
): Promise<McpToolResult> {
  context?.signal.throwIfAborted()
  if (slackToolQueue.pendingCount >= SLACK_MAX_PENDING_REQUESTS) {
    return textResult(
      'Slack request queue is full. Fix: wait for pending calls to finish and retry.',
      true,
    )
  }
  return await slackToolQueue.add(
    async () => await handleToolCall(name, args, context),
  )
}

const slackRequestHandler = createMcpRequestHandler(
  { name: SERVER_NAME, version: SERVER_VERSION },
  SLACK_TOOLS,
  queueSlackToolCall,
  { formatToolError: formatSlackToolError },
)

export async function handleRequest(
  value: unknown,
  options?: McpRequestContext | undefined,
) {
  return await slackRequestHandler(value, options)
}

export async function main(): Promise<void> {
  if (getScriptArgs().length !== 0) {
    throw new Error(
      'MCP server accepts only --json for its native JSON-RPC stream.',
    )
  }
  logger.info(`[${SERVER_NAME}] ready (stdio)`)
  await serveMcpStdio(process.stdin, slackRequestHandler, writeMcpStdioResponse)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'serves Slack reads and operator-authored posts as MCP tools over stdio',
  help: 'Usage: node scripts/vowen/mcp/slack/run.mts [--json]\n--json preserves the native JSON-RPC stream.',
  json: 'native',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
