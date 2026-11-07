#!/usr/bin/env node
// Claude Code Stop hook — ste-language-guard.
//
// Enforces ASD-STE100 Simplified Technical English (STE) on all spoken and
// written communication. STE is the controlled-language standard for
// aerospace technical documentation (ASD-STE100, Issue 9): active voice,
// simple tenses, short sentences, and an approved word list.
//
// Two tiers, same pattern as anti-prose-guard:
//   • Categorical bans — non-STE filler words. These block; the word is the
//     defect, and the fix is to delete it.
//   • Heuristics — passive voice, long sentences, progressive forms. These
//     over-fire, so they report as a nudge.
//
// The block names the words and nothing else. The reason rides Claude Code's
// Stop protocol, which is addressed to the agent, but the harness still shows
// it to the operator - so every word past the list is one the operator reads
// for no reason. Bypass: none — a banned word is deleted, not argued.
//
// Global — the language standard applies to every session, not just
// keel-managed repos.

import { joinAnd } from '@fleet/lib-stable/arrays/join'

import { block, defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { scanReminderText } from '../_shared/stop-nudge.mts'
import type { ReminderGroup } from '../_shared/stop-nudge.mts'
import {
  readLastAssistantTurnText,
  stripCodeFences,
} from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  LONG_SENTENCE,
  NON_STE_WORDS,
  PASSIVE_VOICE,
  PROGRESSIVE_FORM,
} from './patterns.mts'

// Words that are NEVER STE-compliant — same kind of categorical ban as the
// honesty family in anti-prose-guard. A match here is a verdict: delete the
// word. No bypass, no argument — STE does not negotiate on its approved
// vocabulary.
const CATEGORICAL_STE_BANS: ReminderGroup = {
  closingHint:
    'STE approved-word principle: replace with a concrete, measurable statement. "The test passes" instead of "the test obviously passes." See .claude/skills/vowen/prose/SKILL.md for the full STE reference.',
  name: 'ste-categorical',
  patterns: [NON_STE_WORDS],
}

// Heuristic patterns that signal non-STE writing but can over-fire. These
// report as a nudge; the writer judges whether a rewrite is needed.
const HEURISTIC_PATTERNS = [PASSIVE_VOICE, LONG_SENTENCE, PROGRESSIVE_FORM]

export const check = async (payload: ToolCallPayload): Promise<GuardResult> => {
  const rawText = readLastAssistantTurnText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const text = stripCodeFences(rawText)

  // Categorical bans first — these block.
  const catHits = await scanReminderText(text, CATEGORICAL_STE_BANS.patterns)
  // Heuristics second — these nudge.
  const heurHits = await scanReminderText(text, HEURISTIC_PATTERNS)

  if (catHits.length === 0 && heurHits.length === 0) {
    return undefined
  }

  const blocks: string[] = []

  if (catHits.length > 0) {
    // Name every banned word in the turn, not just the first. A hit's snippet
    // holds ~80 chars around one match, so scan the whole turn. `lastIndex`
    // resets first because the regex is `/g` and shared: a stale index yields
    // an empty list and a message that names no word at all.
    NON_STE_WORDS.regex.lastIndex = 0
    const matched = new Set(
      [...text.matchAll(NON_STE_WORDS.regex)].map(m => m[0].toLowerCase()),
    )
    // Heuristics stay out of a blocking message. The writer deletes the named
    // word; a judgment-call nudge they cannot act on in the same edit turns a
    // one-line verdict into a wall.
    blocks.push(
      verdictLine(
        'block',
        'ste-language-guard',
        matched.size > 0
          ? joinAnd([...matched].map(w => `"${w}"`))
          : catHits[0]!.snippet,
      ),
    )
  } else if (heurHits.length > 0) {
    blocks.push(`Style: review ${heurHits[0]!.label}.`)
  }

  if (blocks.length === 0) {
    return undefined
  }

  // When categorical bans fire, block. When only heuristics fire, nudge.
  blocks.push(
    'Revise silently. Do not reply to this guard or announce the correction.',
  )
  if (catHits.length > 0) {
    return block(blocks.join('\n'))
  }
  return notify(blocks.join('\n'))
}

export const hook = defineHook({
  check,
  event: 'Stop',
  global: true,
  type: 'guard',
})

void runHook(hook, import.meta.url)
