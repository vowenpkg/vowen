/**
 * @file GitHub Copilot credentials and request metadata, matching OpenCode v2.
 *   GitHub's device OAuth grant is sent directly to Copilot. It has no refresh
 *   exchange; a revoked grant requires another device login.
 */
import crypto from 'node:crypto'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { readCredential } from './provider-credentials.mts'

export const COPILOT_API_VERSION = '2026-08-01'
export const COPILOT_USER_API_VERSION = '2025-04-01'
export const COPILOT_USER_AGENT = 'keel/ai-balancer'
export const COPILOT_DEFAULT_URL = 'https://api.githubcopilot.com'

export interface CopilotCredential {
  readonly type: 'oauth'
  readonly methodID: 'device'
  readonly access: string
  readonly refresh: string
  readonly expires: 0
  readonly metadata?: { readonly apiEndpoint: string } | undefined
}

/**
 * Only Copilot's HTTPS service origins can receive the GitHub credential.
 */
export function copilotApiEndpoint(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Copilot returned an invalid API endpoint.')
  }
  const allowed =
    url.hostname.endsWith('.githubcopilot.com') ||
    url.hostname.endsWith('.ghe.com')
  if (
    !allowed ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('Copilot returned an unsupported API endpoint.')
  }
  return url.origin
}

export function isCopilotToken(value: unknown): value is string {
  // Bearer credentials cannot include whitespace, controls, or JSON delimiters.
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 16_384 &&
    !/[\s\x00-\x1f\x7f{}]/u.test(value)
  )
}

export function parseCopilotCredential(
  raw: string,
): CopilotCredential | undefined {
  if (!raw.startsWith('{')) {
    return isCopilotToken(raw)
      ? {
          type: 'oauth',
          methodID: 'device',
          access: raw,
          refresh: raw,
          expires: 0,
        }
      : undefined
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (
    !isPlainObject(value) ||
    value['type'] !== 'oauth' ||
    value['methodID'] !== 'device' ||
    value['expires'] !== 0 ||
    !isCopilotToken(value['access']) ||
    value['refresh'] !== value['access']
  ) {
    return undefined
  }
  let metadata: CopilotCredential['metadata']
  if (value['metadata'] !== undefined) {
    const data = value['metadata']
    if (!isPlainObject(data) || typeof data['apiEndpoint'] !== 'string') {
      return undefined
    }
    try {
      metadata = { apiEndpoint: copilotApiEndpoint(data['apiEndpoint']) }
    } catch {
      return undefined
    }
  }
  return {
    type: 'oauth',
    methodID: 'device',
    access: value['access'],
    refresh: value['access'],
    expires: 0,
    ...(metadata ? { metadata } : {}),
  }
}

export interface CopilotAuthorization {
  readonly baseURL: string
  readonly headers: Record<string, string>
}

export async function resolveCopilotAuthorization(
  options: { read?: (() => Promise<string | undefined>) | undefined } = {},
): Promise<CopilotAuthorization | undefined> {
  const { read = () => readCredential('githubCopilotToken') } = {
    __proto__: null,
    ...options,
  } as typeof options
  const raw = await read()
  const credential = raw ? parseCopilotCredential(raw) : undefined
  if (!credential) {
    return undefined
  }
  return {
    baseURL: credential.metadata?.apiEndpoint ?? COPILOT_DEFAULT_URL,
    headers: {
      authorization: `Bearer ${credential.access}`,
      'user-agent': COPILOT_USER_AGENT,
      'openai-intent': 'conversation-edits',
      'x-github-api-version': COPILOT_API_VERSION,
    },
  }
}

export interface CopilotRequestOptions {
  readonly interactionId?: string | undefined
  readonly kind?:
    | 'conversation'
    | 'title'
    | 'compaction'
    | 'subagent'
    | undefined
  readonly initiator?: 'agent' | 'user' | undefined
}

function includesVision(content: unknown): boolean {
  if (!Array.isArray(content)) {
    return false
  }
  return content.some(
    part =>
      isPlainObject(part) &&
      (['image', 'image_url', 'input_image'].includes(String(part['type'])) ||
        (part['type'] === 'tool_result' &&
          Array.isArray(part['content']) &&
          part['content'].some(
            nested => isPlainObject(nested) && nested['type'] === 'image',
          ))),
  )
}

function copilotBodyMetadata(body: unknown): {
  agent: boolean
  vision: boolean
} {
  if (!isPlainObject(body)) {
    return { agent: false, vision: false }
  }
  const messages = Array.isArray(body['input'])
    ? body['input']
    : body['messages']
  if (!Array.isArray(messages)) {
    return { agent: false, vision: false }
  }
  const last = messages.at(-1)
  const toolOnly =
    isPlainObject(last) &&
    Array.isArray(last['content']) &&
    last['content'].length > 0 &&
    last['content'].every(
      part => isPlainObject(part) && part['type'] === 'tool_result',
    )
  return {
    agent: !isPlainObject(last) || last['role'] !== 'user' || toolOnly,
    vision: messages.some(
      message => isPlainObject(message) && includesVision(message['content']),
    ),
  }
}

/**
 * Preserve agent initiation; tool turns and utility calls never become user
 * turns.
 */
export function copilotRequestHeaders(
  body: unknown,
  options: CopilotRequestOptions = {},
): Record<string, string> {
  const metadata = copilotBodyMetadata(body)
  const kind = options.kind ?? 'conversation'
  const types = {
    conversation: 'conversation-agent',
    title: 'conversation-background',
    compaction: 'conversation-compaction',
    subagent: 'conversation-subagent',
  }
  const interaction = options.interactionId
  // Header values cannot contain controls; bound user-supplied session IDs.
  const id =
    interaction &&
    interaction.length <= 256 &&
    !/[\x00-\x1f\x7f]/u.test(interaction)
      ? interaction
      : crypto.randomUUID()
  return {
    'x-initiator':
      options.initiator === 'agent' || metadata.agent || kind !== 'conversation'
        ? 'agent'
        : 'user',
    'x-interaction-type': types[kind],
    'x-interaction-id': id,
    ...(metadata.vision ? { 'copilot-vision-request': 'true' } : {}),
  }
}
