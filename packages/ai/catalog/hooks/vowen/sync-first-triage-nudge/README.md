# sync-first-triage-nudge

**Type:** Stop hook (soft reminder - never blocks).

## Trigger

Fires when the last assistant turn shows all of:

1. a "not found" / "missing" / "unregistered" error shape, AND
2. mention of a vowen-canonical artifact kind (`vowen/*` rule, oxlint plugin,
   `.config/`, `.vowen/scripts/`, `.claude/hooks/vowen/`, `_shared/`, a
   `check-*.mts`), AND
3. evidence the assistant patched the **member** repo's copy (edit verbs aimed
   at a `socket-*` path, "fixed the synced/live copy", `git apply`),

without acknowledging the sync-first path (re-sync / "check the
vowen" / "incomplete sync").

## Why

Member repos hold byte-copies of vowen-canonical content. A missing or
unregistered canonical artifact in a member is almost always an **incomplete
sync** - the sync skips a vowen dir whose template source is git-dirty -
not a real bug. Debugging or hand-patching the member's copy wastes cycles on
code you don't own there - the fix lives upstream in the vowen template,
and re-syncing propagates it.

## Bypass

None - it's a non-blocking reminder. Acknowledge the sync-first path (or
genuinely confirm the artifact is absent from the vowen too) and it stays
quiet.

See CLAUDE.md "Never fork vowen-canonical files locally" (sync-first triage).
