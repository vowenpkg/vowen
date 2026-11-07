/**
 * @file Slack Web API calls. The transport is a parameter so the tests drive
 *   real request shaping without a credential, a socket, or a mocking library.
 */

import { httpJson } from '@fleet/lib-stable/http-request'
import { assertSlackCount } from './validation.mts'
import {
  SlackApiError,
  slackApiErrorMessage,
  slackErrorCode,
} from './errors.mts'

const API_BASE = 'https://slack.com/api'

const REQUEST_TIMEOUT_MS = 15_000

export interface SlackMessage {
  readonly text?: string | undefined
  readonly ts?: string | undefined
  readonly user?: string | undefined
}

export interface SlackEnvelope {
  readonly ok: boolean
  readonly has_more?: boolean | undefined
  readonly error?: string | undefined
  readonly needed?: string | undefined
  readonly messages?: readonly SlackMessage[] | undefined
  readonly response_metadata?:
    | { readonly next_cursor?: string | undefined }
    | undefined
  readonly user?:
    | {
        readonly profile?:
          | { readonly display_name?: string | undefined }
          | undefined
      }
    | undefined
}

/**
 * A call takes a method + params and returns Slack's envelope. Injected so a
 * test asserts the exact method, params and auth header that were built.
 */
export interface SlackRequestOptions {
  readonly signal?: AbortSignal | undefined
}

export interface SlackClientOptions extends SlackRequestOptions {
  readonly transport?: SlackTransport | undefined
}

export type SlackTransport = (
  method: string,
  params: Record<string, string>,
  token: string,
  options?: SlackRequestOptions | undefined,
) => Promise<SlackEnvelope>

export async function httpTransport(
  method: string,
  params: Record<string, string>,
  token: string,
  options?: SlackRequestOptions | undefined,
): Promise<SlackEnvelope> {
  const opts = { __proto__: null, ...options }
  const query = new URLSearchParams(params).toString()
  return await httpJson<SlackEnvelope>(`${API_BASE}/${method}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: REQUEST_TIMEOUT_MS,
    signal: opts.signal,
  })
}

export async function postTransport(
  method: string,
  params: Record<string, string>,
  token: string,
  options?: SlackRequestOptions | undefined,
): Promise<SlackEnvelope> {
  const opts = { __proto__: null, ...options }
  return await httpJson<SlackEnvelope>(`${API_BASE}/${method}`, {
    body: JSON.stringify(params),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    method: 'POST',
    timeout: REQUEST_TIMEOUT_MS,
    signal: opts.signal,
  })
}

/**
 * Slack answers HTTP 200 with `ok: false` for every failure, so a caller that
 * only checks the status code reads a scope error as success.
 */
export function assertOk(envelope: SlackEnvelope, method: string): void {
  if (envelope?.ok === true) {
    return
  }
  throw new SlackApiError(
    slackErrorCode(envelope?.error),
    explainSlackError(envelope, method),
  )
}

/**
 * Slack's error slugs name the condition but not the remedy, and the three
 * below are the ones an operator actually hits.
 */
export function explainSlackError(
  envelope: SlackEnvelope,
  method: string,
): string {
  return slackApiErrorMessage(slackErrorCode(envelope?.error), method, {
    needed: envelope?.needed,
  })
}

export async function readThread(
  token: string,
  channel: string,
  ts: string,
  options?: SlackClientOptions | undefined,
): Promise<readonly SlackMessage[]> {
  const opts = { __proto__: null, ...options }
  const { transport = httpTransport, signal } = opts
  return await readSlackPages(
    token,
    'conversations.replies',
    { channel, ts },
    1000,
    transport,
    { complete: true, signal },
  )
}

export async function readChannel(
  token: string,
  channel: string,
  limit: number,
  options?: SlackClientOptions | undefined,
): Promise<readonly SlackMessage[]> {
  const opts = { __proto__: null, ...options }
  const { transport = httpTransport, signal } = opts
  assertSlackCount(limit, 1000)
  return await readSlackPages(
    token,
    'conversations.history',
    { channel },
    limit,
    transport,
    { signal },
  )
}

export async function searchMessages(
  token: string,
  query: string,
  count: number,
  options?: SlackClientOptions | undefined,
): Promise<SlackEnvelope> {
  const opts = { __proto__: null, ...options }
  const { transport = httpTransport, signal } = opts
  assertSlackCount(count, 100)
  signal?.throwIfAborted()
  const envelope = await transport(
    'search.messages',
    { query, count: String(count) },
    token,
    { signal },
  )
  assertOk(envelope, 'search.messages')
  return envelope
}

export async function resolveUserName(
  token: string,
  user: string,
  options?: SlackClientOptions | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options }
  const { transport = httpTransport, signal } = opts
  signal?.throwIfAborted()
  try {
    const envelope = await transport('users.info', { user }, token, { signal })
    signal?.throwIfAborted()
    return envelope?.ok ? envelope.user?.profile?.display_name || user : user
  } catch {
    signal?.throwIfAborted()
    return user
  }
}

export async function resolveUserNames(
  token: string,
  ids: readonly string[],
  options?: SlackClientOptions | undefined,
): Promise<Map<string, string>> {
  const opts = { __proto__: null, ...options }
  const { transport = httpTransport, signal } = opts
  signal?.throwIfAborted()
  const names = new Map<string, string>()
  const unique = [...new Set(ids)]
  let next = 0
  const resolved: string[] = []
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(8, unique.length) }, async () => {
      while (next < unique.length) {
        const index = next++
        signal?.throwIfAborted()
        resolved[index] = await resolveUserName(token, unique[index]!, {
          transport,
          signal,
        })
      }
    }),
  )
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
  for (const [index, id] of unique.entries()) {
    names.set(id, resolved[index]!)
  }
  return names
}

export async function postMessage(
  token: string,
  channel: string,
  text: string,
  options?:
    | {
        readonly threadTs?: string | undefined
        readonly transport?: SlackTransport | undefined
        readonly signal?: AbortSignal | undefined
      }
    | undefined,
): Promise<SlackEnvelope> {
  const opts = { __proto__: null, ...options }
  const { threadTs, transport = postTransport, signal } = opts
  const params: Record<string, string> = { channel, text }
  if (threadTs) {
    params['thread_ts'] = threadTs
  }
  signal?.throwIfAborted()
  const envelope = await transport('chat.postMessage', params, token, {
    signal,
  })
  assertOk(envelope, 'chat.postMessage')
  return envelope
}

async function readSlackPages(
  token: string,
  method: string,
  params: Record<string, string>,
  maximum: number,
  transport: SlackTransport,
  options?:
    | {
        readonly complete?: boolean | undefined
        readonly signal?: AbortSignal | undefined
      }
    | undefined,
): Promise<readonly SlackMessage[]> {
  const opts = { __proto__: null, ...options }
  const { complete = false, signal } = opts
  const messages: SlackMessage[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    signal?.throwIfAborted()
    const envelope = await transport(
      method,
      {
        ...params,
        limit: String(Math.min(100, maximum - messages.length)),
        ...(cursor ? { cursor } : {}),
      },
      token,
      { signal },
    )
    signal?.throwIfAborted()
    assertOk(envelope, method)
    if (envelope.messages !== undefined && !Array.isArray(envelope.messages)) {
      throw new TypeError('Invalid Slack messages response.')
    }
    messages.push(
      ...(envelope.messages ?? []).slice(0, maximum - messages.length),
    )
    cursor = slackPageCursor(envelope)
    if (!cursor) {
      return messages
    }
    if (
      cursors.has(cursor) ||
      cursors.size >= 100 ||
      (complete && messages.length >= maximum)
    ) {
      throw new RangeError(
        'Slack pagination exceeded its bounded request limit. Fix: read a smaller channel window.',
      )
    }
    cursors.add(cursor)
  } while (messages.length < maximum)
  return messages
}

function slackPageCursor(envelope: SlackEnvelope): string | undefined {
  const cursor = envelope.response_metadata?.next_cursor?.trim()
  if (!cursor && envelope.has_more) {
    throw new RangeError(
      'Slack omitted the continuation cursor. Fix: retry the read.',
    )
  }
  return cursor
}
