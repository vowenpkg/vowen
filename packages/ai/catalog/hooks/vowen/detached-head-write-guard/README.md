# detached-head-write-guard

Blocks a history-writing `git` command when the checkout it would run in has a
detached HEAD.

## Why

A commit made on a detached HEAD belongs to no branch. No push carries it,
`git log main` never shows it, and only someone who thinks to look for a
dangling commit can recover it. The session that made it sees a normal commit,
so the work looks landed and is invisible to everyone else.

The hazard is real rather than theoretical. In one session the harness moved
the working directory across registered worktrees mid-run, with no command
asking it to: `example-repo` to `example-repo-wt-2b` and back. The primary
checkout was on `main`; the worktree sat at a detached HEAD from two weeks
earlier. Nothing was lost only because every command happened to carry an
explicit `cd <repo>;` prefix, which is a habit rather than a guarantee.

## What it checks

The guard does not police the working directory, which is the harness's to
move. It checks the one property that makes a relocation dangerous: writing
history where there is no branch to write it to.

- Blocks the history-writing subcommands listed in
  `HISTORY_WRITING_SUBCOMMANDS` (`commit`, `merge`, `rebase`, and the rest).
- Leaves read-only git alone. Inspecting a detached worktree with
  `status`/`log`/`diff`/`show` is exactly how you find out where you are.
- Stands down when the payload carries no `cwd`, since it has nothing to read.

## Bypass

Legitimate detached work exists - a bisect, a deliberate spike. It just has to
be said out loud, so the guard carries the `detached-head-write` bypass slug
and the user types the grant themselves.

## Exports

- `HISTORY_WRITING_SUBCOMMANDS` - the blocked subcommand set.
- `writesHistory(args)` - whether an argv writes history.
- `headIsDetached(cwd)` - whether that checkout has no branch.
- `describeHead(cwd)` - the short SHA for the block message.
