---
name: tidying-worktrees
description: Land queued worktrees on a local branch, verify each result, and remove completed clean worktrees.
user-invocable: true
allowed-tools: Bash(pnpm run sweep:worktrees:*), Bash(pnpm run worktree:discard-reviewed:*), Bash(node:*), Read
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# tidying-worktrees

Use `pnpm run sweep:worktrees` from the repository root.
It previews cleanup against the local default branch.

```bash
pnpm run worktree:land
pnpm run worktree:land --fix
pnpm run worktree:land --fix --target review
```

## Land and clean up

1. Preview with `--land`. Review the proposed commits and each retained worktree.
2. Add `--fix` to apply the queue. Each eligible clean source lands on the selected local branch. The command does not push.
3. Verify the report. Each landing checks the signed candidate, target SHA and tree, source stability, and retained content before cleanup.
4. Resolve reported conflicts or incomplete work in its owning worktree, then repeat. A source conflict does not stop independent entries.

Local landing uses the existing deferred quality policy. Git integrity checks run before cleanup; this does not certify lint, type checks, or tests.

## Cleanup only

Use `pnpm run sweep:worktrees --fix` to remove completed worktrees without landing new commits.
Add `--target <local-branch>` when another local branch retains the work.
Clean backups use the same containment and safety checks. A branch name, age, or missing remote branch is not proof that its work is retained.

For a candidate with dirty, ignored, or unmerged contents, first inspect its exact path, changed files, and unmerged commits. Land anything useful. If the remaining work is unwanted, use `pnpm run worktree:discard-reviewed <path>` to preview, then add `--fix` to remove that one candidate, including its local edits. Its branch remains.

Automatic cleanup preserves dirty and unmerged work. Reviewed discard bypasses only those retention reasons; it still preserves the primary, current, target, locked, active, dependency-linked, or unsafe-submodule worktrees.
Failed or incomplete safety probes preserve the candidate. Removal rechecks registration, HEAD, path identity, and submodule safety before it acts.
Git refusal preserves the worktree. The adapter does not force removal or delete branches.

For a commit-level report, use `lib/tidy-worktrees.mts --audit --target <local-branch>`.
The vowen-wide adapter uses the canonical roster and the same cleanup engine.
Read [worktree hygiene](../../../../../../template/base/universal/docs/vowen/agents.md/worktree-hygiene.md) for automatic visit and landing cleanup.
