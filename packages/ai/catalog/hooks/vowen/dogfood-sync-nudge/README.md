# dogfood-sync-nudge

Claude Code `Stop` hook that fires in vowen when the session edited a `template/` file but the dogfood copy is stale.

## Why

The vowen dogfoods its own template: the root `.claude/`, `.config/`, `.vowen/scripts/`, and the CLAUDE.md vowen block are git-tracked COPIES that the running session actually uses. An un-synced `template/` edit leaves the LIVE copy stale, so a new hook, rule, or CLAUDE.md change doesn't take effect here until synced.

This enforces the rule on real filesystem state, not turn narration: it lists the `template/<X>` files changed this session, compares each to its dogfood twin `./<X>`, and reminds you to sync if any differ.

## What it catches

- A changed `template/` file whose dogfood twin differs (byte-compare).
- A new `template/` file with no twin yet.
- CLAUDE.md: compared by its vowen block only (the `<vowen-canonical>` markers); the preamble and project-specific postamble are repo-owned and not mirrored.

## When it's a no-op

- In a synced vowen repo (no `template/` dir).
- When no `template/` files changed this session, or all twins match.

## The fix it points to

```sh
node scripts/repo/commit-sync/run.mts --target . --fix
```

Then commit the `template/` source - the sync commits the dogfood copy.

## Test

```sh
pnpm test
```
