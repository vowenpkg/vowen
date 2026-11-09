#!/usr/bin/env node
// Claude Code Stop hook — reply-ref-link-guard.
//
// Blocks turn-end when the chat reply references a GitHub PR or issue as a
// bare `#N`, or a Linear issue as a bare `TEAM-N` id. Outside GitHub's own
// auto-linking surfaces a bare `#N` renders as dead text the owner cannot
// click (CLAUDE.md "Status and reports": reference a PR or issue as a
// clickable Markdown link), and a bare Linear id is dead text anywhere. The
// rewrite is mechanical: a `[#N](…)` link to the pull, or a `[TEAM-N](…)`
// link to the Linear issue — or backtick a literal that is not a reference
// (a shard label, an ordinal, an acronym). The Linear scan carries a
// denylist so standards that share the `CAPS-NUMBER` shape are not mistaken
// for Linear ids.
//
// Two-digit floor: a single digit after `#` is usually an ordinal ("the #1
// priority"), and the references this rule exists for have long since
// crossed #10. A ref already inside a markdown link (`[#123](…)`) never
// fires, and code is exempt twice over — fenced blocks and inline spans are
// both stripped before the scan.
//
// No bypass: linking or backticking the ref always satisfies the guard, so
// it can never deadlock against another Stop guard (the same argument that
// keeps anti-prose-guard's reply path bypass-free).

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardCheck, GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import {
  readLastAssistantTurnText,
  stripCodeFences,
} from '../_shared/transcript.mts'
import { verdictContinuation, verdictLine } from '../_shared/verdict.mts'

// A bare `#N` of two to five digits that is NOT already link text
// (`[#123]`), NOT inside inline code (spans are stripped before scanning;
// the backtick exclusion is a second belt for unbalanced ticks), and NOT
// part of a word or longer token (`abc#12`, `v1.2#34`). A following word
// char (`#12abc`, a hex color like `#12ab34`) disqualifies the match, and
// the five-digit cap keeps an all-numeric hex color (`#112233`) out: a
// six-digit token after `#` is far more likely a color than a ref, and no
// backtracked shorter match survives the trailing-digit lookahead.
const BARE_REF_RE = /(?<![`\w[#])#(\d{2,5})(?![\w#])/g

// A bare Linear issue identifier `TEAM-N` (2–8 uppercase letters, a hyphen,
// 1–6 digits) that is NOT already link text (`[ACME-40]`), NOT inside inline
// code (spans are stripped before scanning; the backtick exclusion is a second
// belt), and NOT part of a longer token. The lookbehind excludes backtick,
// word char, `[` (so `[ACME-40](…)` link text never fires), and `-` (so a
// hyphenated token like `x-ACME-40` does not fire). The lookahead excludes
// word char and `-`, so `ACME-40x` and a multi-hyphen `CVE-2026-42215` (the
// `-` after `2026` disqualifies the match) never fire. The denylist below then
// drops standards/acronyms that share the `CAPS-NUMBER` shape but are not
// Linear teams (UTF-8, SHA-256, ISO-8601). A prefix that is both a real Linear
// team key and standards-shaped is intentionally NOT denied.
const LINEAR_REF_RE = /(?<![`\w[-])[A-Z]{2,8}-\d{1,6}(?![\w-])/g

// All-caps prefixes that look like `TEAM-N` but are standards/protocols/etc,
// not Linear teams. A false positive on an unlisted acronym is recoverable:
// backticking the literal always satisfies the guard. Kept as a Set so the
// per-match membership check is O(1).
const LINEAR_DENYLIST = new Set<string>([
  'CCPA',
  'CERT',
  'CPU',
  'CRLF',
  'CSRF',
  'CSS',
  'CVE',
  'CVSS',
  'CWE',
  'DEB',
  'DLL',
  'DNS',
  'ECMA',
  'ES',
  'EXE',
  'FTP',
  'GDPR',
  'GPG',
  'GPU',
  'HIPAA',
  'HMAC',
  'HOTP',
  'HTML',
  'HTTP',
  'HTTPS',
  'IPV',
  'ISO',
  'JSON',
  'MAC',
  'MD',
  'MITRE',
  'MSI',
  'NIST',
  'NVD',
  'OWASP',
  'PGP',
  'RAM',
  'RPM',
  'RSA',
  'SHA',
  'SMTP',
  'SQL',
  'SSH',
  'SSL',
  'TCP',
  'TLS',
  'TOML',
  'TOTP',
  'UDP',
  'ULID',
  'URI',
  'URL',
  'UTF',
  'UUID',
  'WAF',
  'XML',
  'XSS',
  'YAML',
])

// A `#N` immediately preceded by `stack ` names a GitHub STACK, not a PR, so
// the suggested link has to differ: stacks have no HTML page (probed
// /stacks/N, /stack/N, /pulls/stacks/N — all 404 against a live stack), and
// the stack object's API response carries `url` but no `html_url`. The REST
// URL is the only canonical resolvable surface today; if GitHub ships a
// stacks UI page later, swap STACK_URL_TEMPLATE for it.
const STACK_PREFIX_RE = /\bstack\s*$/i

const PULL_URL_TEMPLATE = 'https://github.com/<owner>/<repo>/pull'
const STACK_URL_TEMPLATE = 'https://api.github.com/repos/<owner>/<repo>/stacks'
// Placeholder `<workspace>` (mirrors the GitHub `<owner>/<repo>` placeholder)
// so no internal workspace slug lives in cascaded hook source. The bundle is
// self-contained on node builtins only — no Vowen utility import.
// Exported so tests can assert the suggestion URL without writing a literal
// `linear.app` URL into a test file. The leak guard would block that literal.
export const LINEAR_URL_TEMPLATE = 'https://linear.app/<workspace>/issue'

const SNIPPET_RADIUS = 28

export type BareRefKind = 'pull' | 'stack' | 'linear'

export interface BareRefHit {
  kind: BareRefKind
  ref: string
  snippet: string
}

/**
 * Remove inline code spans so a quoted `#123` never fires.
 */
export function stripInlineCode(text: string): string {
  return text.replace(/`[^`\n]*`/g, '')
}

/**
 * Remove inline markdown links `[text](url)` so a ref that is already linked
 * never fires. The GitHub `#N` scan relies on the `[` lookbehind alone because
 * a github URL never contains `#N`; a Linear URL DOES repeat the id
 * (`…/issue/ACME-40`), so the whole link — text and url — must be masked
 * rather than relying on the lookbehind, or the id inside the url fires.
 */
export function stripMarkdownLinks(text: string): string {
  return text.replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '')
}

/**
 * Flattened ±radius snippet around `index..index+ref.length`, newlines to
 * spaces, so a multi-line verdict line stays one line.
 */
function snippetAround(text: string, index: number, ref: string): string {
  const start = Math.max(0, index - SNIPPET_RADIUS)
  const end = Math.min(text.length, index + ref.length + SNIPPET_RADIUS)
  return text.slice(start, end).replaceAll('\n', ' ')
}

export function findBareRefHits(text: string): BareRefHit[] {
  const hits: BareRefHit[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null = BARE_REF_RE.exec(text)
  while (match) {
    const ref = `#${match[1]!}`
    if (!seen.has(ref)) {
      seen.add(ref)
      const preceding = text.slice(Math.max(0, match.index - 8), match.index)
      hits.push({
        kind: STACK_PREFIX_RE.test(preceding) ? 'stack' : 'pull',
        ref,
        snippet: snippetAround(text, match.index, ref),
      })
    }
    match = BARE_REF_RE.exec(text)
  }
  // Linear `TEAM-N` refs. The denylist drops standards/acronyms that share the
  // shape; the regex's lookbehind/lookahead already handled link text, code
  // spans (stripped before this call), word-adjacency, and multi-hyphen tokens.
  LINEAR_REF_RE.lastIndex = 0
  match = LINEAR_REF_RE.exec(text)
  while (match) {
    const ref = match[0]
    const prefix = ref.slice(0, ref.indexOf('-'))
    if (!seen.has(ref) && !LINEAR_DENYLIST.has(prefix)) {
      seen.add(ref)
      hits.push({
        kind: 'linear',
        ref,
        snippet: snippetAround(text, match.index, ref),
      })
    }
    match = LINEAR_REF_RE.exec(text)
  }
  return hits
}

/**
 * The rewrite hint for one hit, kind-aware: a PR/issue ref links to the pull
 * page; a stack ref links to the stacks REST URL (no HTML page exists — see
 * STACK_PREFIX_RE above). Backticking a literal always satisfies either.
 */
export function linkSuggestionFor(hit: BareRefHit): string {
  if (hit.kind === 'linear') {
    // `hit.ref` is the full `TEAM-N` id (no leading `#`); the Linear URL
    // appends it verbatim after the placeholder workspace.
    return `link "${hit.ref}" as [${hit.ref}](${LINEAR_URL_TEMPLATE}/${hit.ref}) or backtick a literal`
  }
  const n = hit.ref.slice(1)
  if (hit.kind === 'stack') {
    return `link "stack ${hit.ref}" as [stack ${hit.ref}](${STACK_URL_TEMPLATE}/${n}) - stacks have no HTML page, the API URL is the canonical surface - or backtick a literal`
  }
  return `link "${hit.ref}" as [${hit.ref}](${PULL_URL_TEMPLATE}/${n}) or backtick a literal`
}

export function findReplyRefVerdict(payload: ToolCallPayload): GuardResult {
  const rawText = readLastAssistantTurnText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const hits = findBareRefHits(
    stripMarkdownLinks(stripInlineCode(stripCodeFences(rawText))),
  )
  if (!hits.length) {
    return undefined
  }
  const lines: string[] = []
  for (let i = 0, { length } = hits; i < length; i += 1) {
    const hit = hits[i]!
    const body = `${linkSuggestionFor(hit)} - …${hit.snippet}…`
    lines.push(
      i === 0
        ? verdictLine('block', 'reply-ref-link-guard', body)
        : verdictContinuation(body),
    )
  }
  // Like anti-prose-guard's reply path, this ignores `stop_hook_active` so
  // the verdict survives another guard's retry: a reply rewritten for a
  // different guard can introduce a fresh bare ref.
  return block(lines.join('\n'))
}

// Stop payloads carry no `tool_name`; nothing else should reach this hook,
// but a tool payload returning undefined keeps a miswired entry harmless.
export const check: GuardCheck = payload =>
  payload?.tool_name === undefined ? findReplyRefVerdict(payload) : undefined

export const hook = defineHook({
  check,
  event: 'Stop',
  // MACHINE-WIDE, same reasoning as anti-prose-guard: the reply surface has
  // no repo, and a dead `#N` is just as unclickable answering from a foreign
  // checkout.
  global: true,
  type: 'guard',
})

void runHook(hook, import.meta.url)
