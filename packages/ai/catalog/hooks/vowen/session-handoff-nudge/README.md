# session-handoff-nudge

Stop hook that flags assistant turns offloading context/session-management onto the user - "I'm deep in this session's context", "best done with fresh context", "your call to continue or stop here", "running low on context", "risk a half-finished".

## Why

Session/context budget is the assistant's plumbing, not the user's decision. Surfacing it ("should I continue or stop?") makes the user manage the model's limits and burns their time on coordination instead of work. The user's reaction to exactly this: "I don't understand what you're wanting me to do with this info?... handle it seamlessly in the background."

## What to do instead

When deep / near a limit, handle continuation seamlessly: write a handoff doc to `<repo>/.claude/plans/<name>.md` capturing done/pending/next-step state (plus pointers to any workflow-output designs), save decisions to memory, and continue - or let compaction / a fresh session resume from the doc. Don't narrate it.

## Detection

- Reminder-only (never blocks).
- Fires on `Stop` when the last assistant message matches a context-burden pattern (`matchContextBurden`).
- Fires when the transcript has at least 100 genuine human turns.
- Emits once per evidence band while the alert ledger record remains within its 24-hour TTL. It can emit again after 25 more genuine human turns.
- It counts Claude JSONL through `_shared/transcript.mts` and Codex rollout, storage, or transcript JSONL through the normalized authorization payload.
- It counts two or more verified structural compaction events. Claude uses `type: "system", subtype: "compact_boundary"`; Codex uses `type: "event_msg", payload.type: "context_compacted"`. Duplicate events with the same stable event ID count once.
- It does not count recap prose as a compaction.
- OpenCode has no released `Stop` capability in the cross CLI adapter, so this nudge has no OpenCode Stop path.
- The message asks for a durable `.claude/plans/` handoff with the goal, done, pending, exact next step, and tests. It never ends or switches a thread.
- Exception: if a recent user turn explicitly said stop/pause/we're-done, the phrasing is acknowledgement - skipped.
