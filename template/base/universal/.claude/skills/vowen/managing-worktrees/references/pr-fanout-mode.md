# Mode 2: `pr-fanout`

Create one worktree for each open PR that needs review. Inspect existing worktrees first. Reuse a worktree for the same PR, regardless of its location. Preserve other worktrees.

```bash
gh auth status
gh pr list --json number,headRefName
git worktree list --porcelain
```

For each PR without a worktree, fetch its head into a local review ref. For example, PR 123 uses:

```bash
git fetch origin refs/pull/123/head:refs/remotes/origin/review/pr-123
pnpm run worktree:create pr-review-123 --agent <alias> --scope <reviewed-path> --base=refs/remotes/origin/review/pr-123 --branch=review/pr-123
```

Use the creator's reported absolute path for the review. It allocates a private directory under `os.tmpdir()`. Add `--json` when a caller needs structured output. Do not construct sibling paths or repository-local worktree paths.

An existing branch requires inspection before proceeding. Reuse its worktree when it represents the same review. Do not reset branches or remove another task's checkout.
