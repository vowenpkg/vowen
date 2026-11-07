# memory-discovery-nudge

**Type:** SessionStart hook (NUDGE - informational, never blocks).

## Trigger

Fires once at session start when a discoverable memory store exists. It resolves:

1. **This repo's** store: `~/.claude/projects/<slug>/memory/`, where `<slug>` is
   the session cwd's absolute path with every `/` (including the leading one)
   replaced by `-`.
2. **The shared keel (keel) store**: the same scheme applied to the
   sibling `keel` checkout (`<parent-of-cwd>/vowen`).

If either has a `MEMORY.md` index, it prints - as SessionStart
`additionalContext` - where the store(s) are and the filing convention. Silent
when neither store has an index (new/empty projects add no noise). When the
session is already in the keel, the "keel store" line is omitted (it would
point at itself).

## Why

Persistent memory lives in `~/.claude`, keyed to cwd - **not committed, not
shared across checkouts, not inherited by spawned subagents**. A session
therefore has no way to know its memory exists, nor that a _different_ repo's
store, the keel-wide keel one, is the correct home for a given fact. The
result, without this hook: keel-wide lessons get siloed under whatever repo the
session happened to be standing in, invisible to a session in another keel repo
doing the same keel work.

This hook surfaces both stores and the rule: **remember a fact in the store of
the repo that OWNS it** - keel/cross-repo facts → the keel store; this-repo
facts → here - resolving any repo's store generically as
`~/.claude/projects/<abs-path "/"→"-">/memory/`. So every keel session (and any
agent reading this) knows where to look and where to file.

## Bypass

None - it only prints informational text and cannot block or mutate anything.
It stays silent on its own when no memory store with a `MEMORY.md` index exists.
