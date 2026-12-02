#!/usr/bin/env node
// Claude Code PreToolUse hook: convo-prose-nudge.
//
// This hook checks PR and issue bodies before Claude posts them with `gh`.
// It reads inline bodies and body files.
// It reports throat-clearing openers, closing filler, demanding request
// framing, honesty framing, and other unclear prose patterns.
//
// A report is a reminder on stderr. It exits with code 0 and does not block.
// Use the prose skill and references/conversational.md to rewrite the body.
//
// The dispatcher selects Bash commands that contain `gh pr` or `gh issue`.
// The vowen parser detects `gh` commands. A parse failure exits silently.

import { readFileSync } from 'node:fs'

import { GH_VALUE_FLAGS, positionalArgs } from '../_shared/positional-args.mts'
import { AI_SLOP_PATTERNS } from '../_shared/ai/slop-patterns.mts'
import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import {
  HONESTY_FRAMING_RE,
  HONESTY_LABEL,
} from '../_shared/honesty-framing.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import type { Command } from '../_shared/shell/command.mts'
import { stripAllCodeSpans, stripQuotedSpans } from '../_shared/transcript.mts'

// Fast pre-dispatch substrings — the dispatcher skips this hook unless one
// appears in the raw payload.
export const triggers: readonly string[] = ['gh issue', 'gh pr']

// The `gh` subcommands that take a --body and post to GitHub.
const PR_ISSUE_SUBCOMMANDS = new Set(['comment', 'create', 'edit'])
const PR_ISSUE_TOPIC = new Set(['issue', 'pr'])
const REQUEST_FRAMING_CHECK = {
  label: 'request framing: "I expect the following behavior"',
  re: /\bI expect the following behavior\b/i,
} as const

// Each entry: a human-readable label and the regex to test against the BODY
// TEXT (not a shell command — these patterns are safe from no-hook-cmd-regex).
const ANTIPATTERN_CHECKS: ReadonlyArray<{
  readonly label: string
  readonly re: RegExp
}> = [
  { label: 'filler: "Hope this helps"', re: /Hope this helps/i },
  { label: 'opener: "I\'ve gone ahead"', re: /I['']ve gone ahead/i },
  { label: 'opener: "I took a look"', re: /\bI took a look\b/i },
  { label: 'opener: "In this PR, I"', re: /\bIn this PR[,.]?\s+I\b/i },
  {
    label: 'filler: "Let me know if you have any questions"',
    re: /Let me know if you have any questions/i,
  },
  { label: 'opener: "Let me"', re: /\bLet me\b/i },
  // Honesty framing is the shared _shared/honesty-framing.mts source — one
  // matcher across every surface that bans "honest"/"honestly" filler.
  { label: HONESTY_LABEL, re: HONESTY_FRAMING_RE },
  // The no-ai-slop tells share _shared/ai-slop-patterns.mts (mapped to this
  // surface's {label, re} shape) so PR/issue bodies flag the same set.
  ...AI_SLOP_PATTERNS.map(p => ({
    __proto__: null,
    label: p.label,
    re: p.regex,
  })),
]

/**
 * True when the parsed `gh` Command targets a PR/issue posting subcommand
 * (create / edit / comment on pr / issue).
 */
export function isGhPrOrIssuePost(cmd: Command): boolean {
  // args[0] = topic (pr / issue), args[1] = subcommand (create / edit / comment)
  // but global flags like --repo can appear before the topic, so scan.
  // Shared parse: the comment above is right that --repo can precede the
  // topic, but a plain flag filter keeps --repo's VALUE as the first word.
  const nonFlags = positionalArgs(cmd.args, GH_VALUE_FLAGS)
  if (nonFlags.length < 2) {
    return false
  }
  return (
    PR_ISSUE_TOPIC.has(nonFlags[0]!) && PR_ISSUE_SUBCOMMANDS.has(nonFlags[1]!)
  )
}

/**
 * Extract the body text from the arg list of a parsed `gh` Command. Reads
 * inline `--body`/`-b` values and, for `--body-file`/`-F`, the file's contents
 * — `gh` treats the two as equivalent, so checking only the inline form lets
 * every file-backed body reach GitHub unreviewed. An unreadable file yields
 * `undefined` so the nudge stays fail-open. `-F -` (stdin) has no readable
 * path and is skipped.
 *
 * Returns `undefined` when no body argument is found.
 */
export function extractBodyArg(cmd: Command): string | undefined {
  const { args } = cmd
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg === '--body' || arg === '-b') {
      return args[i + 1]
    }
    if (arg.startsWith('--body=')) {
      return arg.slice('--body='.length)
    }
    if (arg === '--body-file' || arg === '-F') {
      return readBodyFile(args[i + 1])
    }
    if (arg.startsWith('--body-file=')) {
      return readBodyFile(arg.slice('--body-file='.length))
    }
  }
  return undefined
}

/**
 * Read a `--body-file` path, returning `undefined` when it is absent, is the
 * stdin sentinel, or cannot be read.
 */
export function readBodyFile(filePath: string | undefined): string | undefined {
  if (!filePath || filePath === '-') {
    return undefined
  }
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
}

// A body this size reads as a wall of text on GitHub; past either bound the
// nudge suggests folding supporting material under <details> (see
// references/conversational.md "Use GitHub's formatting when structure is
// earned"). Bodies already using <details> are structured — no suggestion.
const LONG_BODY_MIN_CHARS = 2000
const LONG_BODY_MIN_LINES = 30

/**
 * True when `body` is long enough to want collapsed sections and does not
 * already use any.
 */
export function needsCollapsedSections(body: string): boolean {
  if (body.includes('<details')) {
    return false
  }
  return (
    body.length >= LONG_BODY_MIN_CHARS ||
    body.split(/\r?\n/).length >= LONG_BODY_MIN_LINES
  )
}

/**
 * Return the label strings for every antipattern that matched in `body`.
 * An empty array means no hits.
 */
export function findAiScaffoldingPhrases(body: string): string[] {
  const hits: string[] = []
  for (let i = 0, { length } = ANTIPATTERN_CHECKS; i < length; i += 1) {
    const entry = ANTIPATTERN_CHECKS[i]!
    const match = entry.re.exec(body)
    if (match) {
      hits.push(`${entry.label} — matched “${match[0]}”`)
    }
  }
  const requestText = stripQuotedSpans(stripAllCodeSpans(body))
  const requestMatch = REQUEST_FRAMING_CHECK.re.exec(requestText)
  if (requestMatch) {
    hits.push(`${REQUEST_FRAMING_CHECK.label} — matched “${requestMatch[0]}”`)
  }
  return hits
}

// GFM alert blockquotes accept exactly five keywords; typos ([!NOTES],
// [!warning]) render as literal text on GitHub. Mirrors the
// socket-gfm-alert-keywords markdownlint rule for the gh-body path.
const GFM_ALERT_KEYWORDS = new Set([
  'CAUTION',
  'IMPORTANT',
  'NOTE',
  'TIP',
  'WARNING',
])

/**
 * GFM syntax problems in a `gh --body` string: bad alert keywords, a
 * `</summary>` with no blank line before markdown body content, and
 * malformed task-list entries. Same three classes the markdownlint rules
 * enforce on file surfaces — this covers the gh pr/issue path where no
 * file ever exists. Returns one label per hit; empty means clean.
 */
export function findGfmSyntaxHits(body: string): string[] {
  const hits: string[] = []
  const lines = body.split(/\r?\n/)
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    const alert = /^\s*>\s*\[!([A-Za-z]+)\]/.exec(line)
    if (alert && !GFM_ALERT_KEYWORDS.has(alert[1]!.toUpperCase())) {
      hits.push(
        `line ${i + 1}: [!${alert[1]}] is not a GFM alert keyword — use [!NOTE]/[!TIP]/[!IMPORTANT]/[!WARNING]/[!CAUTION]`,
      )
    } else if (alert && alert[1] !== alert[1]!.toUpperCase()) {
      hits.push(
        `line ${i + 1}: [!${alert[1]}] must be uppercase ([!${alert[1]!.toUpperCase()}]) to render as an alert`,
      )
    }
    if (/<\/summary>\s*$/i.test(line)) {
      const next = lines[i + 1]
      if (
        next !== undefined &&
        next.trim() !== '' &&
        !/^\s*<\/details>/i.test(next)
      ) {
        hits.push(
          `line ${i + 1}: blank line required after </summary> or GitHub renders the <details> body as literal text`,
        )
      }
    }
    if (/^\s*[-*+]\s+\[\]/.test(line)) {
      hits.push(
        `line ${i + 1}: task-list checkbox needs a space — \`- [ ]\`, not \`- []\``,
      )
    }
  }
  return hits
}

export const check = bashGuard(command => {
  const ghCmds = commandsFor(command, 'gh')
  for (let i = 0, { length } = ghCmds; i < length; i += 1) {
    const cmd = ghCmds[i]!
    if (!isGhPrOrIssuePost(cmd)) {
      continue
    }
    const body = extractBodyArg(cmd)
    if (!body) {
      continue
    }
    const hits = findAiScaffoldingPhrases(body)
    const gfmHits = findGfmSyntaxHits(body)
    const suggestFold = needsCollapsedSections(body)
    if (hits.length === 0 && gfmHits.length === 0 && !suggestFold) {
      continue
    }
    const issues: string[] = [...hits, ...gfmHits]
    if (suggestFold) {
      issues.push(
        'long body with no collapsed sections - fold supporting material under <details><summary>label</summary>',
      )
    }
    return notify(
      `convo-prose-nudge: gh body has ${issues.length} issue(s): ${issues.join('; ')} - rewrite through the prose skill (.claude/skills/vowen/prose, conversational mode).`,
    )
  }
  return undefined
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  scope: 'convention',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
