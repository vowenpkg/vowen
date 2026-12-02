/**
 * @file The third-party AI coding agents the vowen refuses to be co-credited
 *   with. `ai-attribution.mts` owns the MATCHERS; this module owns the VENDOR
 *   DATA they are built from, because the vendor list changes on a different
 *   clock than the matching logic and would otherwise push that file past its
 *   size cap every time a new agent ships.
 *   Three tiers, because the tokens differ in how safely they stand alone:
 *   a DOMAIN in the trailer address is unambiguous, a bot HANDLE
 *   (`factory-droid`, `devin-ai-integration`) never occurs as a human name,
 *   and an AMBIGUOUS product word (`amp`, `jules`, `warp`, `cody`) is a real
 *   human name that only counts as attribution beside an agent qualifier.
 *   Precision matters more than recall here: a false positive blocks a
 *   legitimate human co-author from being credited, which is a worse failure
 *   than one uncaught trailer that the domain and handle tiers will usually
 *   catch anyway.
 *   This module is GATE-FREE and dependency-free on purpose, matching
 *   `ai-attribution.mts`: a Claude hook imports it on the operator's
 *   possibly-older Node.
 */

import { sortedBy, sortedStrings } from '../sorted-by.mts'

/**
 * Email domains belonging to an AI coding agent vendor. A `Co-authored-by:`
 * address at one of these is attribution no matter what display name precedes
 * it, which is what makes this the highest-confidence tier.
 */
export const AI_VENDOR_EMAIL_DOMAINS: readonly string[] = [
  'all-hands.dev',
  'anthropic.com',
  'augmentcode.com',
  'bito.ai',
  'blitzy.com',
  'codeium.com',
  'codegen.com',
  'coderabbit.ai',
  'cognition-labs.com',
  'cognition.ai',
  'continue.dev',
  'cubic.dev',
  'cursor.com',
  'cursor.sh',
  'devin.ai',
  'ellipsis.dev',
  'entelligence.ai',
  'factory.ai',
  'greptile.com',
  'korbit.ai',
  'lovable.dev',
  'magic.dev',
  'openai.com',
  'phind.com',
  'potpie.ai',
  'qodo.ai',
  'refact.ai',
  'replit.com',
  'sourcegraph.com',
  'sourcery.ai',
  'sweep.dev',
  'tabnine.com',
  'trae.ai',
  'traycer.ai',
  'warp.dev',
  'windsurf.com',
  'zed.dev',
]

/**
 * Bot account handles and slugs. Each is a distinctive multi-token identifier
 * an agent platform registers for itself, so none can collide with a human
 * contributor's name the way a bare product word can.
 */
export const AI_AGENT_HANDLES: readonly string[] = [
  'all-hands-ai',
  'amp-bot',
  'ampcode',
  'augment-agent',
  'augment-code',
  'baz-bot',
  'blackboxapp',
  'blitzy-ai',
  'bugbot',
  'charlie-helps',
  'claude-bot',
  'codebuff',
  'codegen-sh',
  'coderabbitai',
  'codex-bot',
  'codiumai',
  'continue-bot',
  'cubic-dev-ai',
  'cursor-agent',
  'cursoragent',
  'devin-ai-integration',
  'droid-bot',
  'ellipsis-dev',
  'entelligence-ai',
  'factory-droid',
  'gemini-code-assist',
  'google-labs-jules',
  'greptile-apps',
  'kilocode',
  'korbit-ai',
  'macroscope-app',
  'openhands-agent',
  'opencode-agent',
  'potpie-ai',
  'qodo-ai',
  'qodo-merge-pro',
  'refact-ai',
  'roomote',
  'sourcery-ai',
  'sweep-ai',
  'traycer-ai',
  'windsurf-bot',
]

/**
 * Product names distinctive enough to count on their own in a trailer. Each is
 * either multi-token or a coined word no contributor is plausibly named.
 */
export const AI_AGENT_DISPLAY_NAMES: readonly string[] = [
  'amazon q',
  'antigravity',
  'blackbox ai',
  'claude code',
  'cline',
  'codeium',
  'codewhisperer',
  'coderabbit',
  'copilot',
  'cursor agent',
  'devin ai',
  'factory droid',
  'gemini code assist',
  'github copilot',
  'greptile',
  'junie',
  'kilo code',
  'openai codex',
  'openhands',
  'qodo',
  'roo code',
  'sourcegraph cody',
  'swe-agent',
  'tabnine',
  'traycer',
  'windsurf',
]

/**
 * Product words that are also ordinary human names or English words. These
 * count only beside an agent qualifier, so `Co-authored-by: Jules Verne` stays
 * a human co-author while `Co-authored-by: Jules Bot` does not.
 */
export const AI_AGENT_AMBIGUOUS_NAMES: readonly string[] = [
  'aider',
  'amp',
  'blitzy',
  'bolt',
  'charlie',
  'cody',
  'continue',
  'cursor',
  'droid',
  'goose',
  'jules',
  'kimi',
  'lovable',
  'phind',
  'roo',
  'sweep',
  'trae',
  'v0',
  'warp',
  'zed',
]

/**
 * Author-email denylist entries for `git-authors.json`, one whole-domain
 * wildcard per vendor domain. An AI vendor's domain never belongs on a commit
 * this vowen authors, so the domain tier transfers to the author check whole.
 */
export const AI_DENIED_AUTHOR_EMAILS: readonly string[] =
  AI_VENDOR_EMAIL_DOMAINS.map(domain => `*@${domain}`)

/**
 * Author-name denylist entries for `git-authors.json`: every bot handle and
 * distinctive product name, plus the `<handle>[bot]` form GitHub stamps as the
 * author name of a commit an App made. The AMBIGUOUS tier is left out on
 * purpose - those words only count beside an agent qualifier, and an
 * author-name check has no qualifier to read, so including them would reject a
 * human named Jules.
 */
export const AI_DENIED_AUTHOR_NAMES: readonly string[] = sortedStrings(
  [
    ...AI_AGENT_HANDLES,
    ...AI_AGENT_HANDLES.map(handle => `${handle}[bot]`),
    ...AI_AGENT_DISPLAY_NAMES,
  ].filter(name => !AI_AGENT_AMBIGUOUS_NAMES.includes(name)),
)

/**
 * The qualifier that promotes an ambiguous product word to attribution. A
 * trailing `[bot]`, or a neighbouring `ai`/`bot`/`agent`/`assistant` token, is
 * what a platform adds to its own name and what a human co-author never has.
 */
const AGENT_QUALIFIER = String.raw`(?:\[bot\]|[\s-]*(?:ai|bot|agent|assistant)\b)`

/**
 * Escape a literal token for embedding in a regex. The vendor lists carry dots
 * and brackets, and an unescaped dot would let `cursor.sh` match `cursorXsh`.
 */
function escapeToken(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
}

/**
 * Build an alternation from a token list, longest first so the regex engine
 * prefers the most specific token when two share a prefix (`qodo-merge-pro`
 * over `qodo-ai`).
 */
function alternation(tokens: readonly string[]): string {
  return sortedBy(tokens, (a, b) => b.length - a.length)
    .map(escapeToken)
    .join('|')
}

/**
 * A trailer address at an AI-vendor domain, matching both the angle-bracketed
 * form git writes and a bare address.
 */
export const AI_VENDOR_EMAIL_RE: RegExp = new RegExp(
  String.raw`@(?:${alternation(AI_VENDOR_EMAIL_DOMAINS)})\b`,
  'i',
)

/**
 * An AI agent's registered bot handle, bounded so a handle cannot match inside
 * a longer word.
 */
export const AI_AGENT_HANDLE_RE: RegExp = new RegExp(
  String.raw`(?<![\w-])(?:${alternation(AI_AGENT_HANDLES)})(?![\w-])`,
  'i',
)

/**
 * An AI agent's product name: a distinctive one on its own, or an ambiguous one
 * carrying an agent qualifier.
 */
export const AI_AGENT_NAME_RE: RegExp = new RegExp(
  String.raw`(?<![\w-])(?:(?:${alternation(AI_AGENT_DISPLAY_NAMES)})(?![\w-])` +
    String.raw`|(?:${alternation(AI_AGENT_AMBIGUOUS_NAMES)})${AGENT_QUALIFIER})`,
  'i',
)
