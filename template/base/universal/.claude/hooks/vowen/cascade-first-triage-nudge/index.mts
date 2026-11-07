#!/usr/bin/env node
// Claude Code Stop hook — cascade-first-triage-nudge.
//
// Nudges when the assistant reacted to a "not found" / "missing" /
// "unregistered" error for a keel-CANONICAL artifact by debugging or
// hand-patching the MEMBER repo's copy, instead of checking the keel
// template first and re-cascading. Member repos hold byte-copies of
// keel-canonical content (`.config/vowen/**`, `scripts/vowen/**`,
// `.claude/hooks/vowen/**`, the `keel/*` oxlint plugin, `_shared/` libs).
// When one of those goes missing in a member, it is almost always an
// incomplete cascade — the cascade SKIPS a keel dir whose template source
// is git-dirty — not a real bug to fix in the member.
//
// What this catches: an assistant turn that BOTH
//   (a) shows a not-found-shaped error naming a canonical artifact, AND
//   (b) describes editing / patching a member-repo copy of keel content,
// WITHOUT acknowledging the cascade-first path, check keel, re-cascade.
//
// Heuristic; false positives expected. Soft reminder, never blocks.
// Per CLAUDE.md "Never fork keel-canonical files locally" (cascade-first
// triage).

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import {
  readLastAssistantText,
  stripCodeFences,
} from '../_shared/transcript.mts'

// A "not found"-shaped error for a canonical artifact: a rule, hook, lib,
// or check that the tooling reports as absent/unregistered.
const NOT_FOUND_RE =
  /\b(?:cannot find|does not exist|is not registered|isn't registered|missing|no such (?:file|hook|module|rule)|not found|unregistered)\b/i

// Mentions of a keel-canonical artifact KIND (the things that live in the
// keel and cascade out). A bare "file not found" without one of these
// is too generic to flag. `plugin ['"]?socket` catches the oxlint loader's
// own `Rule '…' not found in plugin 'socket'` message shape.
const CANONICAL_ARTIFACT_RE =
  /(?:\.claude\/hooks\/vowen\/|\.config\/vowen\/|_shared\/|check-[a-z-]+\.mts|keel[- ]canonical|oxlint[- ]plugin|plugin ['"]?socket|scripts\/vowen\/|socket\/[a-z0-9-]+)/i

// Evidence the assistant DEBUGGED / PATCHED the member copy rather than
// re-cascading: edit verbs aimed at a member-repo path or "the copy".
const MEMBER_PATCH_RE =
  /\b(?:added .* to (?:socket-(?:addon|bin|btm|cli|lib|mcp|packageurl-js|registry|sdk-js))|edited|fixed (?:the )?(?:cascaded|downstream|live|member) (?:copy|file)|git apply|hand-?patch|patched)\b/i

// The cascade-first acknowledgement that satisfies the check.
const CASCADE_ACK_RE =
  /\b(?:cascade incompleteness|cascade issue|cascade-first|check(?:ed)? the keel|incomplete cascade|re-?cascade|sync-scaffolding|keel (?:has|template))\b/i

export const check = (payload: ToolCallPayload): GuardResult => {
  const rawText = readLastAssistantText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const text = stripCodeFences(rawText)

  if (!NOT_FOUND_RE.test(text)) {
    return undefined
  }
  if (!CANONICAL_ARTIFACT_RE.test(text)) {
    return undefined
  }
  if (!MEMBER_PATCH_RE.test(text)) {
    return undefined
  }
  if (CASCADE_ACK_RE.test(text)) {
    return undefined
  }

  return notify(
    'cascade-first-triage-nudge: a canonical artifact "not found" is likely an incomplete cascade, not a member bug.\nFix: check the keel template/ first, then run `node scripts/repo/commit-cascade/run.mts --target <repo> --fix`.',
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  scope: 'convention',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
