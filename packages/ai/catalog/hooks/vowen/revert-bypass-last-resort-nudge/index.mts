#!/usr/bin/env node
// Claude Code Stop hook — revert-bypass-last-resort-nudge.
//
// Fires at turn-end. Scans the last assistant turn for the canonical
// `Allow revert bypass` phrase — the agent PROPOSING that the operator
// authorize a work-discarding revert (git reset --hard / restore / checkout /
// clean / stash drop). When it appears, reminds the agent that the revert
// bypass is THE LAST resort: it is reached for only when push-forward is
// genuinely impossible, never as the first answer to a blocked reset or a
// diverged branch.
//
// The vowen rule (CLAUDE.md "fix-forward-not-revert"): before reaching for a
// revert, try fix forward. This session repeatedly proposed the revert bypass
// to discard UNPUSHED local work (a reset to origin, a diverged branch) where
// push-forward — rebase onto origin, fix the failure, amend, lease-force-push
// local main — was available. That is the footgun this nudge codifies: the
// same finding fired several times in one session, so it is promoted from
// prose to an enforcer (memory-codification).
//
// Push-forward moves to exhaust BEFORE the revert bypass:
//   - diverged / non-fast-forward → `git rebase origin/<branch>` (or
//     `git fetch --unshallow` then `git merge --ff-only` on "unrelated
//     histories"), then push.
//   - unwanted local commit → amend it, or land a follow-up FIX commit, never
//     discard.
//   - local main ahead → reconcile FORWARD (lease-force-push local main), the
//     canonical direction in squash-cadence repos.
//
// Why a reminder, not a block: the phrase is prose in the assistant's own turn,
// not a tool call, so there is nothing to refuse. The no-revert-guard already
// BLOCKS the destructive command; this nudge catches the agent HANDING the
// operator the bypass too early, at the very turn that did it.
//
// A phrase inside a code fence (a quoted plan, an example) is ignored —
// code-fence stripping is always on.
//
// Verdict: notify (informational; never blocks). Fail-open on any error.

import { bypassPhrasesFor } from '../_shared/bypass.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readLastAssistantText } from '../_shared/transcript.mts'

// Derived from the ONE canonical slug list so this nudge's trigger phrase can
// never drift from the phrase the no-revert-guard prompts and the detector
// accepts.
const REVERT_BYPASS_PHRASE = bypassPhrasesFor(['revert'])[0]!

// Strip ONLY fenced (```…```) blocks: a phrase quoted in a fenced example must
// not fire, but the agent PROPOSES the bypass with the phrase in INLINE
// backticks (`Allow revert bypass`), which the shared `stripCodeFences` treats
// as a code-shaped span and drops — so fenced-only stripping is the right
// bound here.
const FENCED_BLOCK = /```[\s\S]*?```/g

export const check = (payload: ToolCallPayload): GuardResult => {
  const text = readLastAssistantText(payload?.transcript_path)
  if (!text) {
    return undefined
  }
  if (!text.replace(FENCED_BLOCK, ' ').includes(REVERT_BYPASS_PHRASE)) {
    return undefined
  }
  return notify(
    `revert-bypass-last-resort-nudge: \`${REVERT_BYPASS_PHRASE}\` is THE last resort. ` +
      'Before asking for it, exhaust push-forward: rebase onto origin (or ' +
      'fetch --unshallow + merge --ff-only), fix the failure, amend, or ' +
      'lease-force-push local main. Reach for the revert bypass only when ' +
      'push-forward is genuinely not an option.',
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
