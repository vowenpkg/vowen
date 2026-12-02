# rebase-during-merge-guard

**Type:** PreToolUse hook (GUARD - blocks).

## What it does

Blocks a fresh `git rebase <base>` start while a peer's merge or rebase is
already open in the same shared checkout. Observed live: an agent ran rebase
operations against a rebase another actor had started; the two contended on the
index and the working tree was destroyed.

A rebase continuation, abort, skip, or edit-todo is never blocked - those are
the recovery path out of an existing sequencer, and `corrupt-rebase-guard`
already gates a `--continue` that would record a wipe.

## Why it is separate from corrupt-rebase-guard

`corrupt-rebase-guard` judges a `--continue`/`--skip` whose index holds a wipe.
This guard judges the opposite end: a NEW rebase started on top of a peer's open
sequencer, before any index state exists to weigh. Different command, different
signal, no overlap.

## Bypass

`Allow rebase-during-merge bypass`, typed verbatim by the operator.
