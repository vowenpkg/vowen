/**
 * @file Pure text handling for the Slack MCP server — permalink parsing and
 *   mrkdwn rendering. Pure, so the tests lean here rather than on the client.
 */

export interface SlackRef {
  readonly channel: string
  readonly ts: string
}

const TS_SECONDS_LEN = 10
const API_TS_RE = /^\d+\.\d+$/u
const CHANNEL_RE = /^[A-Z][A-Z0-9]+$/iu
// `/archives/` + a channel id + `/p` + the dot-stripped timestamp.
const PERMALINK_PATH_RE = /^\/archives\/([A-Z0-9]+)\/p(\d+)$/iu

/**
 * Takes a permalink or a `channel` + `ts` pair, so a pasted "Copy link" works
 * unconverted. Undefined when the input is neither.
 */
export function parseSlackRef(
  input: string,
  options?: { readonly ts?: string | undefined } | undefined,
): SlackRef | undefined {
  const { ts } = {
    __proto__: null,
    ...options,
  } as { ts?: string | undefined }
  const trimmed = input.trim()
  if (!trimmed) {
    return undefined
  }
  let url: URL | undefined
  try {
    url = new URL(trimmed)
  } catch {
    url = undefined
  }
  if (url) {
    const match = PERMALINK_PATH_RE.exec(url.pathname)
    if (
      url.protocol === 'https:' &&
      url.hostname.endsWith('.slack.com') &&
      match
    ) {
      const threadTs = url.searchParams.get('thread_ts')
      if (threadTs !== null && !API_TS_RE.test(threadTs)) {
        return undefined
      }
      return {
        __proto__: null,
        channel: match[1]!.toUpperCase(),
        ts: threadTs ?? permalinkTsToApiTs(match[2]!),
      } as unknown as SlackRef
    }
  }
  if (
    CHANNEL_RE.test(trimmed) &&
    ts &&
    (API_TS_RE.test(ts) || /^p\d+$/u.test(ts))
  ) {
    return {
      __proto__: null,
      channel: trimmed.toUpperCase(),
      ts: ts.startsWith('p') ? permalinkTsToApiTs(ts) : ts,
    } as unknown as SlackRef
  }
  return undefined
}

export function parseSlackArgumentsRef(
  args: Record<string, unknown>,
): SlackRef | undefined {
  return parseSlackRef(String(args['url'] ?? ''), {
    ts: args['ts'] === undefined ? undefined : String(args['ts']),
  })
}

/**
 * `p1788519936685169` -> `1788519936.685169`, which is the only form the API
 * accepts. Idempotent, so applying it twice is safe.
 */
export function permalinkTsToApiTs(raw: string): string {
  const digits = raw.startsWith('p') ? raw.slice(1) : raw
  if (digits.includes('.') || digits.length <= TS_SECONDS_LEN) {
    return digits
  }
  return `${digits.slice(0, TS_SECONDS_LEN)}.${digits.slice(TS_SECONDS_LEN)}`
}

export interface RenderedMessage {
  readonly author: string
  readonly text: string
  readonly ts: string
}

// `<@` + a U (user) or W (Slack Connect) id + an optional `|label` + `>`.
const MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g
// `<#` + a C (channel) or G (private group) id + an optional `|name` + `>`.
const CHANNEL_MENTION_RE = /<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g
// `<` + an http(s) url up to `|` or `>` + an optional `|label` + `>`.
const LINK_RE = /<(https?:\/\/[^|>]+)(?:\|([^>]*))?>/g

/**
 * Unwraps Slack's angle-bracket entities; left raw, a thread reads as a wall of
 * `<@U123>` ids that name nobody.
 */
export function renderMrkdwn(
  text: string,
  options?:
    | { readonly names?: ReadonlyMap<string, string> | undefined }
    | undefined,
): string {
  const { names = new Map<string, string>() } = {
    __proto__: null,
    ...options,
  } as { names?: ReadonlyMap<string, string> | undefined }
  return text
    .replace(MENTION_RE, (_m, id: string) => `@${names.get(id) ?? id}`)
    .replace(
      CHANNEL_MENTION_RE,
      (_m, id: string, name: string | undefined) => `#${name || id}`,
    )
    .replace(LINK_RE, (_m, url: string, label: string | undefined) =>
      label ? `[${label}](${url})` : url,
    )
}

/**
 * Every user id the messages mention or were authored by, so a caller resolves
 * them in one pass rather than per message.
 */
export function collectUserIds(
  messages: ReadonlyArray<{
    user?: string | undefined
    text?: string | undefined
  }>,
): string[] {
  const ids = new Set<string>()
  for (let i = 0, { length } = messages; i < length; i += 1) {
    const message = messages[i]!
    if (message.user) {
      ids.add(message.user)
    }
    const { text } = message
    if (text) {
      for (const match of text.matchAll(MENTION_RE)) {
        ids.add(match[1]!)
      }
    }
  }
  return [...ids]
}

export function renderThread(messages: readonly RenderedMessage[]): string {
  const lines: string[] = []
  for (let i = 0, { length } = messages; i < length; i += 1) {
    const message = messages[i]!
    lines.push(`${message.author} (${message.ts}):`, message.text, '')
  }
  return lines.join('\n').trimEnd()
}
