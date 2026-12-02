# Mode 4: `land`

Land one small local change. Use another commit to correct it if needed. Do not run a vowen-wide audit before landing a known commit.

## Fast local iteration

Commit the selected changes in the source worktree. Land that signed commit onto local `main`:

```bash
node .claude/skills/vowen/managing-worktrees/lib/land.mts <commit-sha> --local --iterate
```

`--iterate` is local-only and accepts one commit. It checks commit signatures and target stability. It skips tests, type checks, lint, and formatting. Run CI after landing. Fix failures in another commit. This command does not push to `origin`.

The command fast-forwards when possible. It replays a commit when histories diverged. It skips content-equivalent commits. Resolve a content conflict in the source worktree, commit, and retry. Commit dirty source edits before landing. Target edits remain when they do not conflict.

## Required validation and remote delivery

Use the default dry run to require a type check. Lint and formatting are advisory:

```bash
node .claude/skills/vowen/managing-worktrees/lib/land.mts <commit-sha>
```

For validated delivery to `origin/<base>`, execute the remote path:

```bash
node .claude/skills/vowen/managing-worktrees/lib/land.mts <commit-sha> --push
```

Remote delivery always uses required quality and a fast-forward push. `--iterate` cannot be combined with `--push`.

## Backlog cleanup

Use `pnpm run worktree:land` only when the task is to review a backlog and clean completed worktrees. Add `--fix` to apply eligible landings. Do not use a backlog scan to land one known commit.
