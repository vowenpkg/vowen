#!/usr/bin/env node
// Claude Code Stop hook — dont-blame-nudge.
//
// Scans the assistant's most recent turn for phrases that blame the
// user (or "the linter") for state that was actually produced by the
// assistant's own scripts (pre-commit autofix, sync-scaffolding
// cascades, lint --fix passes, format-on-save) OR by a PARALLEL
// AGENT SESSION editing the same checkout.
//
// Why this exists: jdalton repeatedly saw the assistant claim "the
// user reverted my edits" / "the linter stripped my !s" / "the linter
// rewrote it" when in fact the change came from the assistant's own
// template canonical sources + sync-cascade scripts, OR from a
// concurrent session committing to the shared `.git/`. Files changing
// between Read and Edit ("modified since read") and tracked content
// the assistant didn't touch getting rewritten are a parallel agent's
// fingerprint, not a linter. Blaming the user / "the linter" instead
// of investigating is a deferral pattern: it stops debugging without
// finding the actual cause.
//
// Runs in BLOCKING mode so the assistant must continue the turn and
// either (a) prove the blame is correct with evidence (a commit
// hash, a hook output, etc.) or (b) keep investigating the actual
// script that produced the reverted state. The block holds on every
// turn-end, retries included — see the note at the check.
//
// Not disableable by env var — the only escape hatch is the
// `Allow <X> bypass` phrase.

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { RuleViolation } from '../_shared/stop-nudge.mts'
import { scanReminderText } from '../_shared/stop-nudge.mts'
import {
  readLastAssistantText,
  stripCodeFences,
  stripQuotedSpans,
} from '../_shared/transcript.mts'

const NAME = 'dont-blame-nudge'

const PATTERNS: readonly RuleViolation[] = [
  {
    label: 'blaming user/linter for revert without evidence',
    // Matches phrases that attribute state to the user / linter
    // *as the cause*, with no investigation attached. The shape:
    // "user reverted X" / "linter stripped Y" / "user prefers Z".
    // These are deferral phrases when said about state produced
    // by the assistant's own scripts (sync-cascade, pre-commit
    // autofix, oxlint --fix, oxfmt).
    regex:
      /\b(?:the\s+)?(?:formatter|linter|user)\s+(?:keeps?|prefers?|preserves?|reformatted|removed|reverted|rewrote|stripped|undid)\b|\buser['']s\s+(?:intentional|preferred|preserved)\s+state\b|\b(?:removed|reverted|stripped)\s+by\s+(?:the\s+)?(?:formatter|linter|user)\b|\b(?:the\s+)?(?:linter|user)\s+(?:chose|picked|wants)\s+(?:to\s+keep|to\s+remove|to\s+strip)\b/i,
    why: 'own scripts or a parallel session are the usual cause - investigate, or prove the blame with evidence',
  },
]

export const check = async (payload: ToolCallPayload): Promise<GuardResult> => {
  const rawText = readLastAssistantText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const fencesStripped = stripCodeFences(rawText)
  // Strip quoted spans so the hook doesn't self-fire when the assistant
  // *describes* the phrases it detects (e.g. when this doc-comment is itself
  // paraphrased in a turn summary).
  const text = stripQuotedSpans(fencesStripped)

  const hits = await scanReminderText(text, PATTERNS)
  if (hits.length === 0) {
    return undefined
  }

  const message = [
    `${NAME}: reply blames the user or "the linter" for state your own scripts or a parallel session may have produced - investigate before attributing.`,
    `saw: "${hits[0]!.snippet}"`,
    `fix: prove it (quoted user message, \`git reflog\` entry) or find the real cause: \`git log --oneline -8\` + \`git log -S\` + \`git status --short\`.`,
  ].join('\n')
  return block(message)
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
/* c8 ignore start - standalone entrypoint; only runs when executed directly, not when imported */
void runHook(hook, import.meta.url)
/* c8 ignore stop */
