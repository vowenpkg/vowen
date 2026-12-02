# Default-branch history policy

Admin status is advisory during a history preview. The preview warns when it
cannot confirm admin access. A preview does not authorize a rewrite or push.

Run the current entry point to inspect a plan:

```bash
pnpm run git:history --dry-run
```

This command is preview-only. It reports unconfirmed admin access as a warning.
It does not rewrite or push history. An apply mode is not available.

## Policy by repository

- Vowen keeps one root commit.
- A private vowen member needs the `squash-history` roster opt-in before the
  plan can squash its history.
- Once npm or crates.io records a published source SHA, both private and public
  members use logical consolidation above that source boundary. A Homebrew
  release creates the same boundary only when its published artifact records
  a source SHA. GHCR and Homebrew artifacts without one do not create a
  package-release boundary.

A plan keeps every reachable release-tag commit and every registry-recorded
source commit in the branch ancestry with its SHA unchanged. The boundary
includes release commits from merged side branches. Unreachable tag refs stay
unchanged and do not block a plan. Logical consolidation can group only
eligible unreleased commits after that boundary. If a published source SHA
cannot be verified, the planner must refuse to propose a rewrite.

Read the plan output before any history change. A successful preview does not
authorize a rewrite.

See [`history-rewrites`](history-rewrites.md) for other rewrite rules.
