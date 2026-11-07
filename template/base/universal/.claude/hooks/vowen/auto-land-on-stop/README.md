# auto-land-on-stop

**Type:** Stop hook (NUDGE - informational, never blocks).

## What it does

At turn-end, the hook finds worktrees in the session's origin repository. It
admits creator-owned worktrees and shared default-branch checkouts. A peer or
unowned linked origin cannot start a landing. A primary topic checkout can
locate admitted worktrees, but its own changes are excluded.

The hook passes all staged, unstaged, and untracked Git paths to the landing
engine. Both sides of a rename are included. User holds from the origin and
target checkout apply before landing.

The landing engine handles source selection, generated files, conflicts,
Git-operation locks, and signed commits through the repository gates. The hook
uses the origin repository's engine when present, with the keel engine
as a fallback. A failed or timed-out landing produces no success message.

The hook stands down during a cascade, history squash, or active landing.

## Bypass

None. The hook can create commits but does not block a stop. Use the hold
command to exclude work from automatic landing.
