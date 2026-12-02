# no-amend-peer-commit-guard

**Type:** PreToolUse(Bash) hook (BLOCK - exit 2).

## Trigger

Blocks `git commit --amend` when **both** hold for the target repo's HEAD:

1. HEAD is **ahead of its upstream branch**, or the remote default branch when no upstream exists, so the amend rewrites unpublished history; and
2. HEAD's commit timestamp is **older than ~10 min**, so its owner is uncertain.

Together those mean the amend may fold your change into a **parallel session's** unpublished commit, with no remote copy to recover from.

Allowed: a fresh tip and a tip already backed by its upstream branch. Force-push guards handle publishing a rewritten remote tip.

Detection reads git state from the repo (`extractGitCwd`); the block decision is the pure `shouldBlockAmend(info, nowMs)`.

## Why

A session amended a parallel session's unpushed feature commit while landing an unrelated change - it swept the change into the wrong commit and rewrote its message, costing a reflog recovery. A `git status` HEAD-check before amending catches it; this enforces that check at the Bash layer so no amend path skips it.

## Bypass

The rare intentional amend of an older own-commit:

```
Allow amend-peer bypass
```

Fails open on a malformed payload or unreadable git state.
