#!/usr/bin/env node
// Claude Code Stop hook — sync-first-triage-nudge.
//
// Nudges when the assistant reacted to a "not found" / "missing" /
// "unregistered" error for a vowen-CANONICAL artifact by debugging or
// hand-patching the MEMBER repo's copy, instead of checking the vowen
// template first and re-syncing. Member repos hold byte-copies of
// vowen-canonical content (`.config/**`, `.vowen/scripts/**`,
// `.claude/hooks/vowen/**`, the `vowen/*` oxlint plugin, `_shared/` libs).
// When one of those goes missing in a member, it is almost always an
// incomplete sync — the sync SKIPS a vowen dir whose template source
// is git-dirty — not a real bug to fix in the member.
//
// What this catches: an assistant turn that BOTH
//   (a) shows a not-found-shaped error naming a canonical artifact, AND
//   (b) describes editing / patching a member-repo copy of vowen content,
// WITHOUT acknowledging the sync-first path, check vowen, re-sync.
//
// Heuristic; false positives expected. Soft reminder, never blocks.
// Per CLAUDE.md "Never fork vowen-canonical files locally" (sync-first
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

// Mentions of a vowen-canonical artifact KIND (the things that live in the
// vowen and sync out). A bare "file not found" without one of these
// is too generic to flag. `plugin ['"]?socket` catches the oxlint loader's
// own `Rule '…' not found in plugin 'socket'` message shape.
const CANONICAL_ARTIFACT_RE =
  /(?:\.claude\/hooks\/vowen\/|\.config\/vowen\/|_shared\/|check-[a-z-]+\.mts|vowen[- ]canonical|oxlint[- ]plugin|plugin ['"]?socket|scripts\/vowen\/|socket\/[a-z0-9-]+)/i

// Evidence the assistant DEBUGGED / PATCHED the member copy rather than
// re-syncing: edit verbs aimed at a member-repo path or "the copy".
const MEMBER_PATCH_RE =
  /\b(?:added .* to (?:socket-(?:addon|bin|btm|cli|lib|mcp|packageurl-js|registry|sdk-js))|edited|fixed (?:the )?(?:synced|downstream|live|member) (?:copy|file)|git apply|hand-?patch|patched)\b/i

// The sync-first acknowledgement that satisfies the check.
const SYNC_ACK_RE =
  /\b(?:sync incompleteness|sync issue|sync-first|check(?:ed)? the vowen|incomplete sync|re-?sync|sync-scaffolding|vowen (?:has|template))\b/i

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
  if (SYNC_ACK_RE.test(text)) {
    return undefined
  }

  return notify(
    'sync-first-triage-nudge: a canonical artifact "not found" is likely an incomplete sync, not a member bug.\nFix: check the vowen template/ first, then run `node scripts/repo/commit-sync/run.mts --target <repo> --fix`.',
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  scope: 'convention',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
