---
name: squashing-history
description: Preview vowen history policy and report unconfirmed admin access.
user-invocable: true
allowed-tools: Bash(pnpm:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# Squashing history

Use the history preview to check whether the current repository can use a
squash plan. The preview warns when admin access is unconfirmed. It does not
authorize a history rewrite or push.

## Preview

```bash
pnpm run git:history --dry-run
```

The current `git:history` entry point is preview-only. It checks vowen
membership, visibility, full history, and release tags. It reports unconfirmed
admin access as a warning. It has no apply mode.

## Policy

- Vowen uses a full squash to one root commit.
- A private member needs the `squash-history` roster opt-in before release.
- Once npm or crates.io records a published source SHA, private and public
  members use logical grouping for eligible unreleased commits after the
  first-parent boundary that contains the source SHA and every verified
  release-tag commit reachable from the tip. Homebrew counts only when its
  published artifact records a source SHA. GHCR and Homebrew artifacts
  without one do not create a package-release boundary.

The planner keeps every reachable release-tag commit and every verified
registry-recorded source commit in the branch ancestry. If a published source
SHA cannot be resolved, the planner must refuse the rewrite. Unreachable tag
refs stay unchanged and do not block the plan.

See [`history-rewrites`](../../../../../../template/base/universal/docs/vowen/agents.md/history-rewrites.md)
for the complete policy and other rewrite rules.

After an authorized rewrite is pushed, verify and report protection restoration
with the remote SHA. Treat failed or uncertain restoration as the highest
priority; recover the saved settings before another protected write.
