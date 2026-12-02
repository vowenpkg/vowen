---
name: managing-worktrees
description: Create, fan out, and prune git worktrees for isolated tasks and parallel PR review.
user-invocable: true
allowed-tools: Bash(pnpm run worktree:create:*), Bash(node:*), Bash(git worktree:*), Bash(git branch:*), Bash(git fetch:*), Bash(gh pr list:*), Bash(gh auth status), Bash(ls:*), Read
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# managing-worktrees

The `Parallel Claude sessions` rule requires worktrees for branch work. Use the shared creator for temporary paths and preserve other tasks' worktrees.

## When to use

- **Starting a task that needs a branch.** Spawn a worktree instead of `git checkout`-ing in the primary checkout.
- **Reviewing all open PRs locally.** Create one temporary worktree per PR so each session has its own checkout.
- **Cleaning up stale worktrees** after PRs merge or branches get deleted upstream.

Routine cleanup preserves dirty worktrees so their changes can be landed. If the exact candidate has been reviewed and its changes are unwanted, use `pnpm run worktree:discard-reviewed <path>` to preview it, then add `--fix` to remove that one candidate and its local edits. This does not remove its branch.

## Modes

### Mode 1: `new <task-name>` (default)

Run from the owning repository. The creator allocates a private directory under `os.tmpdir()` and uses the local default branch.

```bash
pnpm run worktree:create <feature> --agent <alias> --scope <repo-path> --branch=<task-branch>
```

Choose a unique agent alias and feature slug. Repeat `--scope` for every source and test path assigned to the feature. Use the reported absolute path. Add `--base=<revision>` for another starting revision or `--json` for structured output. The command does not fetch.

Never assemble repository sibling paths or create new checkouts under `.claude/worktrees/`. The creator validates task names and temporary directories. Preserve existing worktrees at their current locations. Keep the primary checkout on its default branch.

### Mode 2: `pr-fanout`

For each open PR, reuse its existing worktree or allocate a temporary checkout through the creator. Read [references/pr-fanout-mode.md](references/pr-fanout-mode.md) for the full command before fanning out PR review worktrees.

### Mode 3: `prune`

Use `pnpm run sweep:worktrees --fix` to remove clean, inactive worktrees whose work is retained in the local target.
Use `--target <local-branch>` for another destination.
The [cleanup skill](../tidying-worktrees/SKILL.md) explains the containment and safety checks.

### Mode 4: `land`

Prefer one local commit per iteration. Land it quickly, then fix forward in another commit if needed.

Run `node .claude/skills/vowen/managing-worktrees/lib/land.mts <sha> --local --iterate` for one signed commit. This skips tests, types, lint, and formatting. Run CI after landing. Do not run the vowen-wide audit before landing one known commit.

Use required validation for remote delivery. Read [references/land-mode.md](references/land-mode.md) for the short command paths and limits.

Use the [cleanup skill](../tidying-worktrees/SKILL.md) for backlog cleanup. Commit dirty source edits before landing. Try direct iteration for clean candidates with divergent history. Resolve content conflicts, then retry.

## Safety contract

This skill respects four CLAUDE.md rules:

1. **Parallel Claude sessions**: only ever creates new worktrees; never `checkout`-s an existing one.
2. **Worktree hygiene**: automatic cleanup preserves dirty, active, and unverified worktrees. Explicit reviewed discard can remove dirty or unmerged content after safety checks pass.
3. **Public-surface hygiene**: task names must not contain customer / company / internal-tool names. The skill does no redaction; the user picks a clean name.
4. **Default branch resolution**: inspect `refs/remotes/origin/HEAD`, then try local `main` and `master`. A selected target must exist locally.

## Source

The pr-fanout pattern is borrowed from the `/create-worktrees` slash command in https://github.com/evmts/tevm-monorepo/blob/main/.claude/commands/create-worktrees.md, adapted to private temporary directories and the parallel-session safety contract.
