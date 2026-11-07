# revert-bypass-last-resort-nudge

`Stop` hook. Fires at turn-end. Scans the last assistant turn for the canonical
`Allow revert bypass` phrase - the agent PROPOSING that the operator authorize a
work-discarding revert. When it appears, it emits a stderr reminder that the
revert bypass is THE last resort, reached for only when push-forward is
genuinely impossible.

## Why

The keel rule (CLAUDE.md "fix-forward-not-revert"): before reaching for a
revert, try fix forward. The footgun this codifies is the agent HANDING the
operator `Allow revert bypass` too early - to discard UNPUSHED local work (a
reset to origin, a diverged branch) where push-forward was available. The same
finding fired several times in one session, so it is promoted from prose to an
enforcer (memory-codification).

## Push-forward moves to exhaust first

| Situation                    | Forward move                                                     |
| ---------------------------- | --------------------------------------------------------------- |
| diverged / non-fast-forward  | `git rebase origin/<branch>`, then push                         |
| "unrelated histories"        | `git fetch --unshallow` then `git merge --ff-only`              |
| unwanted local commit        | amend it, or land a follow-up FIX commit - never discard        |
| local main ahead             | reconcile FORWARD (lease-force-push local main)                 |

A phrase inside a code fence, such as an example or a quoted plan, is ignored.

## Not a blocker

Stop hooks fire after the turn ended - there is nothing to refuse. The
`no-revert-guard` already BLOCKS the destructive command; this nudge catches the
agent proposing the bypass in prose, at the turn that did it. Exit code is
always 0. It is the prose-side sibling of
[`no-revert-guard`](../no-revert-guard/README.md).

The rule lives in [`CLAUDE.md`](../../../../CLAUDE.md) under "fix-forward-not-revert";
detail in
[`docs/vowen/agents.md/fix-forward-not-revert.md`](../../../../docs/vowen/agents.md/fix-forward-not-revert.md).
