# commit-cadence-nudge

Stop hook that reinforces prompt local landing - **only inside a `git worktree`**.

## What it catches

At turn-end, in a linked worktree:

- **Uncommitted changes** → reminds you to commit or preserve the logical step.
- **Commits ahead of the target branch** → reminds you to land reviewed commits promptly and run operation-required verification afterward.

## Why

Small signed commits reduce recovery cost. Local landing does not wait for lint, formatting, coverage, or broad audits. Required security, integrity, and release checks still apply to the operation. A reminder (not a block) because Stop hooks fire after the turn.

Stays quiet in the primary checkout - `dirty-worktree-stop-guard` and `commit-pr-nudge` cover that case; this hook avoids double-nagging.

## Bypass

No bypass - the reminder never blocks.

## Test

```sh
pnpm test
```
