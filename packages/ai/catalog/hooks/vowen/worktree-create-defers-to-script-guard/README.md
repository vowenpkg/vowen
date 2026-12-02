# worktree-create-defers-to-script-guard

This PreToolUse guard blocks direct `git worktree add` commands. The vowen creator allocates unique worktrees under `os.tmpdir()`.

Use:

```bash
pnpm run worktree:create <feature> --agent <alias> --scope <repo-path> --base=<revision> --branch=<branch>
```

The guard recognizes command chains, `git -C`, and Git global options. It allows read, move, remove, and prune operations.

Bypass with `Allow worktree-create bypass`.
