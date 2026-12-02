#!/usr/bin/env node
// Claude Code PreToolUse + PostToolUse + Stop hook — anti-prose-guard.
//
// The vowen's one BLOCKING prose guard, across both surfaces prose lands on.
//
// PreToolUse (Write/Edit): blocks a write to a human-facing prose surface
// (CHANGELOG.md, docs/**/*.md, README.md) whose content carries an AI-writing
// antipattern — throat-clearing openers, "not X, it's Y" contrasts, any
// em-dash, vague hedging adverbs. The vowen rule (CLAUDE.md "Prose authoring",
// .claude/skills/vowen/prose/SKILL.md): run human-facing prose through the
// prose skill before it lands. This is the hard gate — it supersedes the old
// prose-antipattern-nudge Stop hook (a reminder fires after the write and
// is ignorable; a PreToolUse block stops the bad prose from landing at all).
//
// Stop (the chat reply): blocks turn-end on the CATEGORICAL tier only
// (patterns.mts `CATEGORICAL_PROSE_BANS`, today the honesty family). The
// heuristics stay off the reply — they over-fire, and reply-prose-nudge
// already whispers about them. A categorical match is different in kind: the
// word itself is the defect, so the same law that gates a doc write gates the
// reply. Its verdict requests a silent rewrite without a public explanation.
// The AI-lingo doctrine is ONE guard, never one guard per banned word —
// a new categorical ban joins `CATEGORICAL_PROSE_BANS` and inherits both
// surfaces for free.
//
// Bypass: `Allow prose-antipattern bypass` typed verbatim in a recent user
// turn — doc writes only. The reply has no bypass; rewrite the sentence.

import path from 'node:path'

import { normalizePath } from '../shared/normalize-path.mts'
import { checkTimelessDocsText } from '../shared/timeless-docs.mts'

import {
  findCategoricalProseBanHits,
  findChangelogImplDetail,
  findProseAntipatterns,
} from './patterns.mts'
import {
  readAlerted,
  recordAlerted,
  unalertedTokens,
} from './alerted-ledger.mts'
import { block, defineHook, editGuard, runHook } from '../shared/guard.mts'
import type { GuardCheck, GuardResult } from '../shared/guard.mts'
import type { ToolCallPayload } from '../shared/payload.mts'
import { verdictLine } from '../shared/verdict.mts'
import {
  bypassPhrasePresent,
  readLastAssistantTurnText,
  stripCodeFences,
} from '../shared/transcript.mts'

const BYPASS_PHRASE = 'Allow prose-antipattern bypass'
const CHANGELOG_IMPL_BYPASS_PHRASE = 'Allow changelog-impl-detail bypass'

// Prose surfaces the guard covers, matched against the normalized (forward-
// slash) path. CHANGELOG.md and README.md at any depth; any markdown under a
// `docs/` directory.
const CHANGELOG_RE = /(?:^|\/)CHANGELOG\.md$/
const README_RE = /(?:^|\/)README\.md$/
const DOCS_MD_RE = /(?:^|\/)docs\/.+\.md$/

// Enforcement-defining trees are use-vs-mention exempt: a hook/rule README
// that DOCUMENTS a banned pattern must be able to name it (the honesty
// guard's own README cannot avoid its hook name). Same shape as the
// authorization-phrase guard's phrase-defining-tree exemption. Plain
// segment checks on the ALREADY-normalized path — no separator regex.
const ENFORCEMENT_TREES = ['.claude/hooks/', '.config/oxlint-plugin/'] as const

const ENFORCEMENT_CATALOG = 'docs/vowen/agents.md/hook-registry.md'

function isEnforcementSurface(rawPath: string): boolean {
  const unixPath = normalizePath(rawPath)
  for (let i = 0, { length } = ENFORCEMENT_TREES; i < length; i += 1) {
    const tree = ENFORCEMENT_TREES[i]!
    if (unixPath.startsWith(tree) || unixPath.includes(`/${tree}`)) {
      return true
    }
  }
  return (
    unixPath === ENFORCEMENT_CATALOG ||
    unixPath.endsWith(`/${ENFORCEMENT_CATALOG}`)
  )
}

function isProseSurface(normalizedPath: string): boolean {
  if (isEnforcementSurface(normalizedPath)) {
    return false
  }
  return (
    CHANGELOG_RE.test(normalizedPath) ||
    README_RE.test(normalizedPath) ||
    DOCS_MD_RE.test(normalizedPath)
  )
}

/**
 * The PreToolUse doc-write verdict: CHANGELOG implementation detail first,
 * then the full prose-antipattern table. The CHANGELOG rule is checked first
 * because the more specific guidance wins — a writer told only "no
 * implementation detail" knows what to do next, where the generic table entry
 * would leave them guessing which of its rows applied.
 */
export function findProseWriteVerdict(
  filePath: string,
  content: string | undefined,
  payload: ToolCallPayload,
): GuardResult {
  if (content === undefined) {
    return undefined
  }
  const normalized = normalizePath(filePath)
  if (!isProseSurface(normalized)) {
    return undefined
  }
  const rel = path.basename(filePath)

  // CHANGELOG-only: reject implementation detail (dep bumps, internal
  // mechanism names, "resolved by upgrading X"). A changelog states
  // user-visible behavior, not how it was delivered. Runs before the
  // general prose check so the more specific guidance wins.
  if (CHANGELOG_RE.test(normalized)) {
    const implHits = findChangelogImplDetail(content)
    if (
      implHits.length &&
      !bypassPhrasePresent(
        payload.transcript_path,
        CHANGELOG_IMPL_BYPASS_PHRASE,
      )
    ) {
      const evidence = implHits
        .map(hit => `${hit.label} "${hit.match}"`)
        .join('; ')
      return block(
        [
          verdictLine(
            'block',
            'anti-prose-guard',
            `${rel} carries implementation detail: ${evidence}`,
          ),
          `fix: state the user-visible change instead (bypass response "${CHANGELOG_IMPL_BYPASS_PHRASE}")`,
          '',
        ].join('\n'),
      )
    }
  }

  if (!CHANGELOG_RE.test(normalized)) {
    const timelessHits = checkTimelessDocsText(normalized, content)
    if (
      timelessHits.length > 0 &&
      !bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE)
    ) {
      const evidence = timelessHits
        .slice(0, 3)
        .map(hit => `${hit.rule} "${hit.match}"`)
        .join('; ')
      return block(
        [
          verdictLine('block', 'anti-prose-guard', `${rel} - ${evidence}`),
          `fix: remove dates, phase/wave/tier rollout labels, vN milestones, and "shipped" wording before writing docs (bypass response "${BYPASS_PHRASE}")`,
          '',
        ].join('\n'),
      )
    }
  }

  const hits = findProseAntipatterns(content)
  if (!hits.length) {
    return undefined
  }
  if (bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE)) {
    return undefined
  }
  const evidence = hits.map(hit => `${hit.label} "${hit.match}"`).join('; ')
  // Each pattern carries the replacement to write; fold the distinct whys into
  // the Fix line so the verdict stays at three lines.
  const seen = new Set<string>()
  for (const hit of hits) {
    if (hit.why) {
      seen.add(hit.why)
    }
  }
  return block(
    [
      verdictLine('block', 'anti-prose-guard', `${rel} - ${evidence}`),
      `fix: rewrite the flagged span(s) (${[...seen].join('; ')}), then retry (bypass response "${BYPASS_PHRASE}")`,
      '',
    ].join('\n'),
  )
}

// `vowenOnly` replaces the spec-level `scope: 'convention'`: it gates the
// DOC-WRITE path on the edited file living in a vowen-managed repo, exactly as
// the spec-level scope did, while leaving the Stop path unscoped. A chat reply
// has no file to judge, and the banned framing is just as wrong in a foreign
// checkout — the standalone guard this absorbed fired everywhere, and folding
// it in must not quietly shrink that reach to vowen repos only.
export const checkDocWrite = editGuard(findProseWriteVerdict, {
  vowenOnly: true,
})

/**
 * The reply verdict: the categorical bans, scanned against the last assistant
 * turn with code fences stripped so a banned token QUOTED in a fence (this
 * hook's own README, a matcher source, a post-mortem) never fires. Runs on
 * Stop AND PostToolUse — see `check` for why PostToolUse closes the
 * interrupted-turn gap a Stop-only scan left open.
 */
export function findReplyProseVerdict(payload: ToolCallPayload): GuardResult {
  const rawText = readLastAssistantTurnText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const hits = findCategoricalProseBanHits(stripCodeFences(rawText))
  if (!hits.length) {
    return undefined
  }
  // One terse line: name the banned words, drop the surrounding-prose snippet.
  // The reply is already rendered, so re-quoting the span being replaced only
  // adds noise the agent re-reads while rewording - the matched token is the
  // whole instruction. Distinct tokens on a single line, no per-hit banner, no
  // label, no lecture (doctrine stays on the edit-time surfaces).
  const matched = [...new Set(hits.map(hit => hit.matched))]
  // The once-per-session ledger is a POST-SHIP concession, not a general one.
  //
  // Stop fires BEFORE the reply is delivered, so a block there is always
  // actionable: the agent deletes the word and the turn proceeds. Consulting
  // the ledger here was a real hole — a token already announced from a
  // PostToolUse scan (a banned word inside a tool COMMAND, say) marked itself
  // alerted for the rest of the session, and the same word then shipped
  // unblocked in reply prose. Surface and occurrence differ; the token alone is
  // the wrong key.
  //
  // PostToolUse keeps the ledger: it fires on every tool result and the scan
  // window spans the whole turn, so an already-shipped token would otherwise
  // re-block at each later tool call — noise the agent cannot act on, since it
  // cannot edit text it already sent, and a block cancels the command chain it
  // interrupts.
  const shipped =
    (payload as { hook_event_name?: string | undefined }).hook_event_name ===
    'PostToolUse'
  let announce = matched
  if (shipped) {
    const now = Date.now()
    announce = unalertedTokens(
      readAlerted(payload.cwd, payload.transcript_path, now),
      matched,
    )
    if (!announce.length) {
      return undefined
    }
    recordAlerted(payload.cwd, payload.transcript_path, announce, now)
  }
  const words = Array.from(announce, token => `"${token}"`).join(', ')
  // Blocks even mid-retry of another Stop guard. Degrading to a notice there
  // opened a real hole: a reply rewritten to satisfy a DIFFERENT guard can
  // introduce the banned framing, and on that retry this one only whispered,
  // so the word shipped. The two-guards-deadlock worry does not apply, because
  // deleting a word always satisfies this guard - it can never demand what
  // another guard forbids. Nothing here reads `stop_hook_active`, which is how
  // the verdict survives the retry.
  return block(
    [
      verdictLine('block', 'anti-prose-guard', `delete ${words}`),
      'Rewrite the pending reply silently; do not mention this check.',
    ].join('\n'),
  )
}

// One check, three payload shapes. The reply scan runs on Stop, whose payload
// carries no `tool_name`, AND on PostToolUse. PostToolUse fires the moment a
// tool's result lands, so a banned token emitted in the prose before that tool
// call is caught before the turn can be interrupted. A Stop-only scan misses
// that case: no Stop fires when a user message arrives mid-turn, so the token
// ships one turn late. The doc-write check runs on PreToolUse only. PostToolUse
// and PreToolUse both carry `tool_name`, so they are told apart by
// `hook_event_name`, the raw payload field declared in
// `_shared/dispatch-hook.mts`.
export const check: GuardCheck = payload => {
  const eventName = (payload as { hook_event_name?: string | undefined })
    .hook_event_name
  if (eventName === 'PostToolUse' || payload?.tool_name === undefined) {
    return findReplyProseVerdict(payload)
  }
  return checkDocWrite(payload)
}

export const hook = defineHook({
  bypass: ['prose-antipattern', 'changelog-impl-detail'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: ['PreToolUse', 'PostToolUse', 'Stop'],
  // MACHINE-WIDE. The Stop path judges the REPLY, which has no repo — a banned
  // word is just as wrong answering from a foreign checkout, and that is what
  // the `vowenOnly: true` on `checkDocWrite` (rather than a spec-level
  // `scope: 'convention'`) was for: scope the file surface, leave the reply
  // surface universal. That intent shipped unrealized. Without this flag the
  // hook is only wired into repos carrying a synced `.claude/settings.json`,
  // so every session in a non-vowen repo ran with the vowen's ONLY blocking
  // prose guard absent — the honesty ban had zero coverage there, because the
  // one globally-wired reply hook (`reply-prose-nudge`) does not carry the
  // categorical tier. Enforced by
  // `.vowen/scripts/check/categorical-prose-bans-are-live.mts`.
  global: true,
  // No `matcher`: a Stop payload has no tool, and a tool-filtered entry is
  // skipped outright for a tool-less payload (`hookHandlesTool`), which would
  // silently unwire the Stop surface. `editGuard` already returns undefined for
  // any non-edit tool, so the PreToolUse path costs one comparison.
  type: 'guard',
})

void runHook(hook, import.meta.url)
