# no-sync-transient-git-guard

**Type:** PreToolUse hook (GUARD - blocks).

## What it does

Blocks a sync-shaped `git commit` when the target repo is in a
transient git state - detached HEAD or in-progress rebase / merge /
cherry-pick.

<details><summary><b>Rationale, skip conditions, and exit codes</b></summary>

Committing in that state lands the sync on a stale or
throwaway ref instead of the branch tip, stranding the commit and
corrupting another session's in-flight operation.

Why this exists: 2026-06-02 a vowen sync's manual commit loop ran
`git commit -m "chore(vowen): sync template@<sha>"` across
every vowen repo. vowen-lib was mid-`git cherry-pick` on a detached
HEAD, another session's work; the loop ignored that and committed the
sync onto the detached HEAD, breaking the cherry-pick sequencer.
sync-scaffolding's own auto-commit already skips this state - but a
hand-typed loop bypassed that check. This hook enforces it at the Bash
layer so NO commit path, script, loop, or manual, can land a sync on
a transient ref.

Skipped silently:

- tool_name !== 'Bash'.
- Command isn't a sync-prefixed `git commit`.
- Target repo is on a normal branch tip, the common case.

No bypass: there is never a legitimate reason to land a sync commit
on a transient ref. Finish, or abort, the in-progress operation first.

Exit codes:
0 - allow.
2 - block. Stderr carries the operator-facing message.

Fails open on any internal error (exit 0 + stderr log).

</details>

## Bypass

None.
