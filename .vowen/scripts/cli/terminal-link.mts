/*
 * @file OSC 8 terminal hyperlinks, and the click-to-copy URL a gate's lane A
 *   uses so the operator never retypes an authorization phrase.
 *
 *   Why this exists rather than vowen-lib's `links/create`: that helper colors
 *   link text and says so in its own docstring ("colors the text but does not
 *   create clickable hyperlinks"). Nothing in the vowen emitted OSC 8 before
 *   this module.
 *
 *   Never submit — the security property this module is built around. A `url`
 *   handler is invokable by ANY local process: `open x-vowen-security--vowen://...`
 *   from an agent is indistinguishable from a human click. If the handler
 *   submitted, an agent could mint a user-role turn carrying an authorization
 *   phrase and defeat every provenance guard in the vowen at once. The human's
 *   Enter keystroke stays the provenance anchor, which is exactly the property
 *   push-protected-branch-guard depends on.
 *
 *   {@link VOWEN_ACTIONS} is a CLOSED set for that reason. Adding a verb here
 *   widens what a click can do, so the bar each one has to clear is: it cannot
 *   put text into a session, and it grants no capability a local process did
 *   not already have. `copy` clears it because a clipboard write is inert until
 *   the operator pastes AND confirms. `next-model` clears it because it steps a
 *   preference file any local process could already write, and it takes no
 *   value from the URL — only a provider name the handler checks against a
 *   three-entry allowlist. A verb that fails that bar does not belong here, and
 *   the absence of a submit/run/exec one is load-bearing rather than
 *   incidental.
 */

import { safeProcessEnv } from '../process/safe-env.mts'

/*
 * The URL scheme the fill handler registers. Namespaced `x-` per RFC 6335's
 * unregistered-scheme convention, and `wh` for vowen, matching the
 * `wh:` HTML-comment marker namespace.
 */
export const VOWEN_URL_SCHEME = 'x-vowen-security--vowen'

/*
 * Put a phrase on the clipboard. Inert until the operator pastes and confirms.
 */
export const COPY_ACTION = 'copy'

/*
 * Step one offload provider to the next model it serves. Takes a provider name
 * and nothing else — no model id rides in the URL, so a click cannot name a
 * target, only ask for the next one in a list the handler builds itself.
 */
export const NEXT_MODEL_ACTION = 'next-model'

/**
 * Every action a vowen URL can carry. Closed on purpose: see the @file header
 * for the bar a new verb has to clear, and why a submit action can never be
 * one.
 */
export const VOWEN_ACTIONS = [COPY_ACTION, NEXT_MODEL_ACTION] as const

export type VowenAction = (typeof VOWEN_ACTIONS)[number]

/**
 * Whether a string names an action a vowen URL may carry.
 *
 * The handler's first gate. Anything else is a URL this vowen did not emit, and
 * the answer to one of those is to do nothing rather than to guess.
 */
export function isVowenAction(value: string): value is VowenAction {
  return (VOWEN_ACTIONS as readonly string[]).includes(value)
}

const OSC = '\u001B]'
const ST = '\u0007'

/*
 * Terminals that render OSC 8. `TERM_PROGRAM` is the reliable signal on macOS;
 * `WT_SESSION` covers Windows Terminal. VS Code's integrated terminal and
 * Apple Terminal are deliberately ABSENT — Apple Terminal renders the escape
 * as visible garbage, which is worse than plain text.
 */
const HYPERLINK_TERM_PROGRAMS = new Set([
  'ghostty',
  'Hyper',
  'iTerm.app',
  'kitty',
  'rio',
  'WezTerm',
])

/**
 * True when the current terminal renders OSC 8 hyperlinks.
 *
 * `FORCE_HYPERLINK` overrides in both directions so a caller can test either
 * branch, and so an operator on an unlisted-but-capable terminal can opt in
 * without a code change.
 */
export function supportsHyperlinks(
  env: NodeJS.ProcessEnv = safeProcessEnv() ?? {},
): boolean {
  const forced = env['FORCE_HYPERLINK']
  if (forced !== undefined && forced !== '') {
    return forced !== '0' && forced.toLowerCase() !== 'false'
  }
  if (env['NO_HYPERLINK'] !== undefined) {
    return false
  }
  if (env['WT_SESSION']) {
    return true
  }
  const program = env['TERM_PROGRAM']
  return program !== undefined && HYPERLINK_TERM_PROGRAMS.has(program)
}

/**
 * `text` as an OSC 8 hyperlink to `url`, or plain `text` when the terminal
 * would show the escape rather than render it.
 *
 * Degrading to plain text is the correct fallback for a gate: lane A must stay
 * copy-pasteable verbatim, so a terminal without hyperlink support loses the
 * click and keeps the phrase.
 */
export function osc8Link(
  text: string,
  url: string,
  env: NodeJS.ProcessEnv = safeProcessEnv() ?? {},
): string {
  if (!supportsHyperlinks(env)) {
    return text
  }
  return `${OSC}8;;${url}${ST}${text}${OSC}8;;${ST}`
}

/**
 * The click-to-copy URL for `text`.
 *
 * The text rides in the URL because the handler must place it on the clipboard
 * verbatim and has no session to look it up from. That is safe precisely
 * BECAUSE filling is all it can do: the URL carries no authority, only text.
 * Encoded with `encodeURIComponent` so a phrase containing spaces or
 * punctuation survives.
 */
export function copyUrl(text: string): string {
  return `${VOWEN_URL_SCHEME}://${COPY_ACTION}?text=${encodeURIComponent(text)}`
}

/**
 * The URL that steps `provider` to the next model it serves.
 *
 * The provider name is the ONLY thing that rides in the URL, and the handler
 * re-checks it against the gauge list before acting - the same check the report
 * page's POST endpoint makes. A caller here cannot name a model, so the worst a
 * forged click can do is advance a list the handler itself built.
 */
export function nextModelUrl(provider: string): string {
  return `${VOWEN_URL_SCHEME}://${NEXT_MODEL_ACTION}?provider=${encodeURIComponent(provider)}`
}

export interface VowenUrlParts {
  readonly action: VowenAction
  /**
   * The query parameters, decoded. Empty for a URL that carries none.
   */
  readonly params: URLSearchParams
}

/**
 * Split a vowen URL into its action and parameters, or undefined when it is not
 * one this vowen emits.
 *
 * Parsed with `URL` rather than by hand so an attacker cannot smuggle a second
 * action past a `startsWith` check. Undefined covers a foreign scheme, an
 * action outside {@link VOWEN_ACTIONS}, and a string `URL` refuses outright.
 */
export function parseVowenUrl(raw: string): VowenUrlParts | undefined {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return undefined
  }
  if (parsed.protocol !== `${VOWEN_URL_SCHEME}:`) {
    return undefined
  }
  // A custom scheme puts the action in the HOST; non-special hosts keep
  // their case, so the match is exact. Case variants are refused.
  const action = parsed.hostname
  return isVowenAction(action)
    ? { action, params: parsed.searchParams }
    : undefined
}

/**
 * Lane A's rendering of an authorization phrase: clickable where supported,
 * verbatim everywhere.
 *
 * Callers pass the phrase ALONE, never a sentence containing it. A gate's lane
 * A is copy-pasteable by rule, so the link text has to be exactly what the
 * operator would otherwise type.
 */
export function toCopyLink(
  text: string,
  env: NodeJS.ProcessEnv = safeProcessEnv() ?? {},
): string {
  return osc8Link(text, copyUrl(text), env)
}

/**
 * Render a Markdown copy link for chat surfaces that render Markdown. The
 * visible phrase stays exact, and the URL remains fill-only.
 */
export function toMarkdownCopyLink(text: string): string {
  const label = text
    .replaceAll('\\', '\\\\')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
  return `[${label}](${copyUrl(text)})`
}

export interface BypassProtocolPresentation {
  readonly kind: 'bypass'
  readonly phrases: readonly string[]
}

export interface BypassProtocolResult {
  readonly reason: string
  readonly presentation?: BypassProtocolPresentation | undefined
}

/**
 * Parse a structured dispatcher block without trusting unvalidated metadata.
 */
export function parseBypassProtocol(
  text: string,
): BypassProtocolResult | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  if (
    Reflect.get(parsed, 'decision') !== 'block' ||
    typeof Reflect.get(parsed, 'reason') !== 'string'
  ) {
    return undefined
  }
  const presentation = Reflect.get(parsed, 'presentation')
  if (
    typeof presentation === 'object' &&
    presentation !== null &&
    Reflect.get(presentation, 'kind') === 'bypass' &&
    Array.isArray(Reflect.get(presentation, 'phrases')) &&
    Reflect.get(presentation, 'phrases').every(
      (phrase: unknown) => typeof phrase === 'string' && phrase.length > 0,
    )
  ) {
    return {
      reason: String(Reflect.get(parsed, 'reason')),
      presentation: {
        kind: 'bypass',
        phrases: [...(Reflect.get(presentation, 'phrases') as string[])],
      },
    }
  }
  return { reason: String(Reflect.get(parsed, 'reason')) }
}

/**
 * Add terminal copy links to the canonical backtick-quoted bypass phrases.
 * Unsupported terminals receive the original message byte-for-byte.
 */
export function renderBypassTerminalMessage(
  message: string,
  presentation?: { readonly phrases: readonly string[] } | undefined,
  env: NodeJS.ProcessEnv = safeProcessEnv() ?? {},
): string {
  if (presentation === undefined || !supportsHyperlinks(env)) {
    return message
  }
  let rendered = message
  for (const phrase of presentation.phrases) {
    rendered = rendered.replaceAll(`\`${phrase}\``, () =>
      toCopyLink(phrase, env),
    )
  }
  return rendered
}

/**
 * Add Markdown copy links to the canonical backtick-quoted bypass phrases.
 * The plain message is returned when no structured bypass metadata exists.
 */
export function renderBypassMarkdownMessage(
  message: string,
  presentation?: { readonly phrases: readonly string[] } | undefined,
): string {
  if (presentation === undefined) {
    return message
  }
  let rendered = message
  for (const phrase of presentation.phrases) {
    rendered = rendered.replaceAll(`\`${phrase}\``, () =>
      toMarkdownCopyLink(phrase),
    )
  }
  return rendered
}

/*
 * The in-session run prefix. Typing `! <cmd>` in the Claude Code prompt runs
 * the command in THIS session, so its output lands in the conversation instead
 * of a detached terminal the agent cannot read.
 */
export const RUN_PREFIX = '! '
