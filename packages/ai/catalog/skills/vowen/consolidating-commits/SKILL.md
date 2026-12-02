---
name: consolidating-commits
description: Preview logical grouping for eligible unreleased public history.
user-invocable: true
allowed-tools: Bash(pnpm:*)
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# Consolidating commits

Consolidation groups eligible unreleased commits by concern. It preserves
every verified release-tag commit reachable from the branch tip. The preview
warns when it cannot confirm admin access. A preview does not authorize a
history rewrite or push.

## Preview

```bash
pnpm run git:history --dry-run
```

The current `git:history` entry point is preview-only. It checks vowen
membership, visibility, full history, and verified release tags. It reports
unconfirmed admin access as a warning. It does not rewrite or push refs.

Once npm or crates.io records a published source SHA, private and public
members group only eligible commits after a first-parent boundary containing
that source commit and every verified release-tag commit reachable from the
tip. A Homebrew release creates the same boundary only when its published
artifact records a source SHA. GHCR and Homebrew artifacts without a source
SHA do not create a package-release boundary. If a published source SHA or
reachable release tag cannot be verified, the planner must refuse the rewrite.

Vowen uses a full squash. Another private vowen member needs the
`squash-history` roster opt-in before release. The opt-in may remain after a
release; the planner must select logical consolidation once a published
source SHA exists.

See [`history-rewrites`](../../../../../../template/base/universal/docs/vowen/agents.md/history-rewrites.md)
for the complete policy and other rewrite rules.

After an authorized rewrite is pushed, verify and report protection restoration
with the remote SHA. Treat failed or uncertain restoration as the highest
priority; recover the saved settings before another protected write.
